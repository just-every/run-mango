import type { Platform } from '@/core/shared/platform'
import { campaignAssetKey } from '../campaign-assets/limits'
import { readImageHeader } from '../campaign-assets/image-header'

const pages = /^\/agents\/approvals\/([A-Za-z0-9-]{1,100})(\/picture)?\/?$/

/** The picture of the exact revision a publication request names. The private draft holds it until it is published. */
async function picture(platform: Platform, approval: string) {
  const row = await platform.database.$client.prepare(`SELECT f.image_base64 encoded, json_extract(f.page_json,'$.imageSha256') hash
    FROM agent_door_approvals a JOIN signup_form_revisions f ON f.id=json_extract(a.saved,'$.args.revision_id') AND f.form_id=json_extract(a.saved,'$.args.form_id')
    WHERE a.id=? AND json_extract(a.saved,'$.tool')='mango.forms.publish'`).bind(approval).first<{ encoded: string | null; hash: string }>()
  if (!row) return null
  if (row.encoded) return Uint8Array.from(atob(row.encoded), char => char.charCodeAt(0))
  const stored = await platform.blobs.get(campaignAssetKey(row.hash))
  return stored && new Uint8Array(await (stored as R2ObjectBody).arrayBuffer())
}

/** Answers the owner's own request for that picture. Anyone else gets the door's ordinary not-found page. */
export async function approvalPicture(request: Request, platform: Platform, owner: () => Promise<unknown>) {
  const match = pages.exec(new URL(request.url).pathname)
  if (!match?.[2] || request.method !== 'GET' || !await owner()) return null
  const bytes = await picture(platform, match[1]), header = bytes && readImageHeader(bytes)
  return header ? new Response(bytes, { headers: { 'Content-Type': header.contentType, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox", 'Referrer-Policy': 'no-referrer' } }) : null
}

/** Adds to the door's approval page what its plain text cannot carry: the picture, and that a refused yes sent nothing. */
export async function withApprovalDetail(request: Request, response: Response, platform: Platform) {
  const match = pages.exec(new URL(request.url).pathname)
  if (!match || match[2] || request.method !== 'GET' || !response.ok) return response
  // A closed request no longer names the revision, so it has no picture to show.
  const publication = await platform.database.$client.prepare("SELECT 1 FROM agent_door_approvals WHERE id=? AND json_extract(saved,'$.tool')='mango.forms.publish' AND json_type(saved,'$.args.revision_id')='text'")
    .bind(match[1]).first()
  return new HTMLRewriter()
    .on('[data-approval-summary]', { element(summary) {
      if (publication) summary.append(`<p><img src="/agents/approvals/${match[1]}/picture" alt="The picture this page would show" width="320"></p>`, { html: true })
    } })
    // The door reports a request it cannot prove unfinished as uncertain, never as refused with this code.
    .on('[data-approval-state="refused"][data-approval-code="approval_evidence_changed"],[data-approval-state="refused"][data-approval-code="erasure_in_progress"]', { element(state) {
      state.after('<p>This request did nothing. Nothing was sent, scheduled or published by it. The agent has to ask again.</p>', { html: true })
    } })
    .transform(response)
}
