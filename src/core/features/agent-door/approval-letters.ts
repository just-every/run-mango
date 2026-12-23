import type { Platform } from '@/core/shared/platform'
import { createCampaignLifecycleRepository } from '../lifecycle/campaign-repository'
import { catalogInWords, catalogReadAgain } from '../campaigns/catalog-notes'
import { escapeHtml } from '../campaigns/email-html-policy'
import { letterPreview, type LetterPreview } from './letter-preview'

/** Each letter costs a read of the shop. Past this many on one page, a link opens the letter on its own page. */
const lettersShown = 5
type Row = { id: string; campaign: string; revision: string; savedAt: number | null; text: string | null }
type ShownLetter = { url: string; words: string | null; changed: boolean; preview?: LetterPreview }
export type ShownLetters = Map<string, ShownLetter>

/** The letters with products behind the requests and reviews a page shows, by request or review id. */
export async function approvalLetters(platform: Platform, page: { approvals: string[]; reviews: string[]; filled: boolean }): Promise<ShownLetters> {
  const { $client } = platform.database
  const [approvals, reviews] = await $client.batch<Row>([
    $client.prepare(`SELECT a.id, r.campaign_id campaign, r.id revision, json_extract(a.saved,'$.args.saved_at') savedAt, json_extract(a.saved,'$.summary.text') text
      FROM json_each(?) shown JOIN agent_door_approvals a ON a.id=shown.value
      JOIN campaign_revisions r ON r.id=json_extract(a.saved,'$.args.revision_id') AND r.campaign_id=json_extract(a.saved,'$.args.campaign_id') AND instr(r.email_body,'data-mango-catalog')>0
      WHERE a.state='pending' AND json_extract(a.saved,'$.tool') IN ('mango.issues.schedule','mango.issues.delegate') ORDER BY shown.key`)
      .bind(JSON.stringify(page.approvals)),
    $client.prepare(`SELECT v.id, r.campaign_id campaign, r.id revision, NULL savedAt, json_extract(v.saved,'$.summary.text') text
      FROM json_each(?) shown JOIN agent_door_reviews v ON v.id=shown.value
      JOIN campaign_revisions r ON r.id=json_extract(v.saved,'$.summary.target.id') AND instr(r.email_body,'data-mango-catalog')>0
      WHERE v.state IN ('open','flagged') AND json_extract(v.saved,'$.tool') IN ('mango.issues.schedule','mango.issues.delegate') ORDER BY shown.key`)
      .bind(JSON.stringify(page.reviews)),
  ])
  const repository = createCampaignLifecycleRepository(platform.database)
  const read = new Map([...page.filled ? approvals.results : [], ...reviews.results].map(row => [row.revision, row.campaign]))
  const letters = new Map(await Promise.all([...read].slice(0, lettersShown).map(async ([revision, campaign]) => {
    const snapshot = (await repository.readRevisionSnapshot(campaign, revision))!
    return [revision, { savedAt: snapshot.revision.updatedAt.getTime(), preview: await letterPreview(platform, snapshot) }] as const
  })))
  const shown = (row: Row, url: string): [string, ShownLetter] => {
    const letter = letters.get(row.revision), changed = !!letter && row.savedAt !== null && letter.savedAt !== row.savedAt
    return [row.id, { url, changed, words: row.text && catalogInWords(row.text), preview: changed ? undefined : letter?.preview }]
  }
  return new Map([
    ...approvals.results.map(row => shown(row, `/agents/approvals/${encodeURIComponent(row.id)}`)),
    ...reviews.results.map(row => shown(row, `/app/campaigns/${encodeURIComponent(row.campaign)}`)),
  ])
}

const note = (text: string) => `<p class="notice">${escapeHtml(text)}</p>`

/** The letter above its plain text. In a list it starts folded, with what would stop it in view. */
export function letterHtml({ preview, changed, url }: ShownLetter, nonce: string, listed: boolean) {
  if (changed) return note('This letter changed after the agent asked. A yes to this request does nothing. The agent has to ask again.')
  if (!preview) return `<p><a href="${escapeHtml(url)}">See this letter with its products</a></p>`
  const read = preview.readAt ? `Products read from your shop <time datetime="${escapeHtml(preview.readAt)}">${escapeHtml(preview.readAt)}</time>. ` : ''
  const also = ['Scroll inside the letter to read all of it.',
    ...(preview.otherPictures ? ['Pictures from other sites are not loaded here. Their place names them.'] : []),
    ...(preview.footerAdded ? ['Your postal address and the unsubscribe link are added below the letter as it is sent.'] : []),
  ].join(' ')
  const frame = `<p class="meta" data-letter-read>${read}${escapeHtml(catalogReadAgain)} ${escapeHtml(also)}</p>
    <iframe title="The letter as readers get it" sandbox="" referrerpolicy="no-referrer" width="100%" height="640" style="display:block;margin:12px 0 20px;border:1px solid var(--rer-border);border-radius:8px;background:#fff" srcdoc="${
  // The page's own policy also binds the frame, so its generated styles need this page's nonce.
  escapeHtml(preview.document.replaceAll('<style', `<style nonce="${nonce}"`))}"></iframe>`
  const stop = preview.stop ? `<p class="notice" data-letter-stop>${escapeHtml(preview.stop)}</p>` : ''
  return listed ? `${stop}<details data-letter><summary>The letter as readers get it</summary>${frame}</details>`
    : `<div data-letter><h2 style="margin-top:20px">The letter as readers get it</h2>${stop}${frame}<h3>The same letter as plain text</h3></div>`
}

/** Lets the page load exactly the product pictures it shows, and the letter keep its own inline styling. */
export function letterPolicy(policy: string, letters: ShownLetters) {
  const pictures = new Set([...letters.values()].flatMap(({ preview }) => preview?.pictures ?? []).map(picture => {
    const { origin, pathname } = new URL(picture)
    return origin + pathname.replaceAll(';', '%3B').replaceAll(',', '%2C')
  }))
  return `${policy.replace("img-src 'self'", allowed => [allowed, ...pictures].join(' '))}; style-src-attr 'unsafe-inline'`
}
