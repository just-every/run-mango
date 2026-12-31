import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { plainVersion } from '../move-in/incumbent-policy'
import type { Platform } from '@/core/shared/platform'
import { sha256 } from '@/core/shared/ids'
import { canonicalEmail } from '../audience/identity'
import { domainSpellings, writtenAddress } from '../audience/import-address'
import { emailRestrictions, stopSpellings } from '../audience/reader-standing'
import { ownStopSql } from '../audience/public-resubscribe-policy'
import { saidOn, whereSaid } from '../company-stops/said'
import { dispositionLabel } from '../campaigns/ui/result-copy'
import { flowMessage } from '../lifecycle/flow-revisions'
import { marketingHistory, marketingHistorySql, unresolvedHandoff, type MarketingHistoryRow } from '../lifecycle/marketing-history'
import { marketingFrequencyWindowMs } from '../lifecycle/policies'
import { signupPage } from '../audience/confirmation-mail'
import { preferenceDay } from '../audience/preference-options'
import { localScheduleTime } from '../lifecycle/schedule'
import { loadSenderSettings } from '../settings/sender-persistence'
import { invalid } from './form-record'
import { redact } from './welcome-tools'
import type { NewsletterDesk } from './newsletter-desk'

export const iso = (at: number | Date | null | undefined) => at === null || at === undefined || at === 0 ? null : new Date(at).toISOString()
export const readerEmail = { type: 'string', minLength: 3, maxLength: 320 }
/** The address as Mango holds it. A mail program writes it as "<ann@example.com>", and an accented domain has two spellings,
 * so a stop taken only for the words passed would be answered as done and stop nobody. */
export async function address(db: D1Database, value: unknown, field = 'email') {
  const read = (text: unknown) => { try { return canonicalEmail(text as string) } catch { return undefined } }
  const plain = read(writtenAddress(value as string)), passed = read(value)
  // The answer names the field, never the value. Only the shape is refused, so it never says whether Mango knows the address.
  if (!plain || /[<>()[\]",;:\\]/.test(plain)) throw invalid(`Pass one valid email address in ${field}.`)
  const spellings = [...new Set([...domainSpellings(plain), ...(passed ? [passed] : []), ...stopSpellings(plain)])]
  const { results } = await db.prepare('SELECT email FROM contact_email_addresses WHERE email IN (SELECT value FROM json_each(?))').bind(JSON.stringify(spellings)).all<{ email: string }>()
  return spellings.find(email => results.some(row => row.email === email)) ?? plain
}
export const readerHash = (platform: Platform, email: string) => sha256(`${platform.config.contactHashSalt}:${email}`)
export const contactUrl = (platform: Platform, id: string) => `${platform.config.publicBaseUrl.origin}/app/audience/${id}`

/** The longest pause is the one the reader's own page offers. */
export const lastPauseDay = (now: number, timeZone: string) => localScheduleTime(new Date(now + 90 * preferenceDay), timeZone).slice(0, 10)

type Step = {
  campaign_id: string; title: string; scheduled_at: number; disposition: string | null; reason: string | null; error: string | null; unclear: number | null
  chosen_at: number; delivered_at: number | null; bounced_at: number | null; complained_at: number | null; accepted_at: number | null; terminal_at: number | null; online: string | null
}

type Pause = { until: number; set_at: number }

/** What became of one issue for one reader, in words that never claim more than was recorded. */
function outcome(row: Step, joined: number | null, pause: Pause | null) {
  // An issue sent at once is planned for the minute that already began, so the choice of recipients can come later than the plan.
  if (row.disposition === null) return joined === null || joined > Math.max(row.scheduled_at, row.chosen_at)
    ? { outcome: 'not_for_this_reader', at: null, says: 'The reader had no confirmed subscription when this issue went out.' }
    : pause && pause.set_at <= row.chosen_at && pause.until > row.scheduled_at
      ? { outcome: 'not_for_this_reader', at: null, says: 'The reader had paused all mail when this issue went out.' }
    // Between the approval and the send time the list is already fixed.
    : joined !== null && joined > row.chosen_at
      ? { outcome: 'not_for_this_reader', at: null, says: 'The reader joined after this issue was approved, and an approval fixes the list of readers. They get the next one.' }
    : { outcome: 'not_for_this_reader', at: null, says: 'This reader was not among the recipients when the issue was approved. Mango did not record why.' }
  if (row.complained_at) return { outcome: 'marked_as_spam', at: iso(row.complained_at), says: 'It arrived and was marked as spam. Mango counts that as the reader’s own stop.' }
  if (row.bounced_at || row.disposition === 'bounced') return { outcome: 'bounced', at: iso(row.bounced_at), says: 'The reader’s mail provider returned it.' }
  if (row.delivered_at) return { outcome: 'delivered', at: iso(row.delivered_at), says: 'The reader’s mail provider took it. It may be in spam or another folder. Mango cannot see where.' }
  if (row.unclear) return { outcome: 'unclear', at: null, says: 'The mail provider gave no clear answer. It may or may not have arrived. Mango never sends it again.' }
  if (row.accepted_at) return { outcome: 'accepted_delivery_unknown', at: iso(row.accepted_at), says: 'Mango’s mail provider took it. No report says whether it arrived.' }
  if (row.disposition === 'queued') return { outcome: 'waiting', at: null, says: 'It has not left yet.' }
  if (row.disposition === 'skipped') return { outcome: 'not_sent', at: iso(row.terminal_at), reason: row.reason,
    says: `${dispositionLabel({ disposition: 'skipped', reason: row.reason, count: 1 } as Parameters<typeof dispositionLabel>[0])}.` }
  return { outcome: 'not_sent', at: iso(row.terminal_at), reason: row.error, says: 'The mail provider refused it. Nothing arrived.' }
}

const waits: Record<string, string> = {
  'channel-not-subscribed': 'The reader has no confirmed subscription at an address Mango may write to.',
  'paused-by-recipient': 'The reader paused all mail.',
  'topic-unsubscribed': 'The reader turned this topic off.',
  'recipient-frequency-window': 'The reader asked for fewer issues.',
  'frequency-window': 'Mango leaves a day between two issues to the same reader.',
  'global-holdout': 'The company keeps this reader in its no-mail comparison group.',
  'moved-to-another-address': 'Mango no longer writes to this address. Ask about the new one to see what the reader gets there.',
  dormant: 'The reader has shown no activity for longer than the company’s limit.',
  'contact-merging': 'Two records of this reader are being joined. Ask again in a minute.',
}

async function lastIssues(db: D1Database, contactId: string, joined: number | null, origin: string, now: number) {
  const [{ results }, pause] = await Promise.all([db.prepare(`WITH issues AS (
      SELECT s.id step_id,s.revision_id,s.scheduled_at,v.campaign_id,v.name title FROM campaign_steps s
      JOIN campaign_revisions v ON v.id=s.revision_id JOIN campaigns c ON c.id=v.campaign_id AND c.active_revision_id=v.id
      WHERE s.channel='email' AND s.scheduled_at<=? AND NOT ${flowMessage('s.revision_id')}
        AND EXISTS(SELECT 1 FROM recipient_steps x WHERE x.revision_id=s.revision_id AND x.step_id=s.id)
      ORDER BY s.scheduled_at DESC LIMIT 5)
    SELECT i.campaign_id,i.title,i.scheduled_at,(SELECT min(x.created_at) FROM recipient_steps x WHERE x.revision_id=i.revision_id AND x.step_id=i.step_id) chosen_at,r.transport_disposition disposition,r.skip_reason reason,r.last_error_code error,
      r.delivered_at,r.bounced_at,r.complained_at,COALESCE(r.handed_off_at,r.provider_accepted_at) accepted_at,r.terminal_at,
      (SELECT a.id FROM newsletter_archive a WHERE a.revision_id=i.revision_id) online,
      (SELECT 1 FROM recipient_steps u WHERE u.id=r.id AND ${unresolvedHandoff}) unclear
    FROM issues i LEFT JOIN recipient_steps r ON r.revision_id=i.revision_id AND r.step_id=i.step_id AND r.contact_id=?
    ORDER BY i.scheduled_at DESC`).bind(now, contactId).all<Step>(),
    db.prepare('SELECT paused_until until,updated_at set_at FROM subscriber_preferences WHERE contact_id=?').bind(contactId).first<Pause>()])
  return results.map(row => ({ campaign_id: row.campaign_id, title: row.title, planned_at: iso(row.scheduled_at), ...outcome(row, joined, pause),
    read_online: row.online ? `${origin}/archive/${row.online}` : null }))
}

async function paidAccess(db: D1Database, contactId: string, topicsOn: string[]) {
  const [offered, plans] = await db.batch<Record<string, string | number | null>>([
    db.prepare('SELECT paid_topic topic,free_topic free FROM paid_tier WHERE id=1'),
    db.prepare(`SELECT p.state,p.stripe_status status,p.state_at,json_extract(s.payload,'$.eventType') event FROM paid_subscriptions p
      LEFT JOIN source_records s ON s.provider='stripe' AND s.provider_source_id=p.state_event_id WHERE p.contact_id=?
      ORDER BY p.state='active' DESC,p.state='payment-failed' DESC,p.state_at DESC LIMIT 1`).bind(contactId),
  ])
  const [plan] = plans.results, tier = offered.results[0]
  // Payment and topic choice are separate: a plan that ends never turns the topic off.
  const stillOn = tier && tier.topic !== tier.free && topicsOn.includes(tier.topic as string)
    ? ` The paid topic “${tier.topic}” is still on for this reader. mango.subscribers.set_preferences turns it off.` : ''
  if (!plan) return tier
    ? { state: 'none_recorded', since: null, says: `Mango has no paid plan for this reader. One paid with another address would not show here.${stillOn}` }
    : { state: 'not_offered', since: null, says: 'This newsletter has no paid plan in Mango.' }
  const state = plan.state === 'active' ? 'active' : plan.state === 'canceled' ? 'ended'
    : plan.status !== 'unverified' && plan.event === 'invoice.payment_failed' ? 'payment_failed' : 'unconfirmed'
  return { state, since: iso(plan.state_at as number), says: { active: 'Paid access is on.', ended: 'The paid plan has ended.',
    payment_failed: 'The last payment failed, so paid access is off.', unconfirmed: 'Mango could not confirm the plan with the payment provider, so paid access is off.' }[state] + (state === 'active' ? '' : stillOn) }
}

async function standing(desk: NewsletterDesk, platform: Platform, email: string, now: number) {
  const { audienceService } = desk.services, db = platform.database.$client
  const [restrictions, sender, found] = await Promise.all([
    emailRestrictions(db, value => readerHash(platform, value), email), loadSenderSettings(platform),
    db.prepare(`SELECT c.id,c.email primary_email,c.email_status contact_status,c.email_status_at contact_at,a.channel_status status,a.channel_status_at at
      FROM contact_email_addresses a JOIN contacts c ON c.id=a.contact_id WHERE a.email=?`).bind(email)
      .first<{ id: string; primary_email: string | null; contact_status: string; contact_at: number | null; status: string; at: number | null }>(),
  ])
  const stop = restrictions.find(row => row.kind === 'stop'), everything = restrictions.find(row => row.reason === 'reader-stop')
  const stopped = found && found.contact_status === 'unsubscribed' && !stop ? { at: found.contact_at ?? found.at, reason: 'unsubscribed' } : stop
  const said = stopped ? await readerHash(platform, email).then(hash => whereSaid(db, hash, email)) : null
  const said_stop = stopped ? { how_far: everything ? 'everything' : 'marketing_email', since: iso((everything ?? stopped).at), said_to: said?.said_to ?? null,
    says: everything ? 'The reader asked the company never to write again.'
      : stopped.reason === 'company-stop' && said ? `The person told the company not to write to them on ${saidOn(said.at)}: ${said.said_to}. Mango writes to them no more.`
        : 'The reader stopped the newsletter.' } : null
  const undeliverable = restrictions.find(row => row.kind === 'delivery'), blocked = restrictions.find(row => row.kind === 'block')
  const problems = {
    said_stop,
    mail_failed: undeliverable ? { since: iso(undeliverable.at), says: 'Mail to this address failed, so Mango stopped trying. The reader did not ask for that. A new address helps.' } : null,
    blocked: blocked ? { since: iso(blocked.at), says: blocked.reason.startsWith('erasure')
      ? 'Mango erased an earlier record of this person and keeps mail to the address off. That is not a stop the reader asked for here.'
      : 'The company or its mail provider blocked this address. Only the owner can look into it.' } : null,
  }
  // Only the reader can undo their stop, so the page where they do it comes with it.
  const joinAgain = said_stop ? await signupPage(platform) : {}
  if (!found) return { on_list: false, ...problems, ...joinAgain, note: said_stop ? 'Mango has no reader at this address, and its stop stands.'
    : 'Mango has no reader at this address. The reader may have used another one. Ask them which address the newsletter goes to.' }

  const consent = await db.prepare(`SELECT max(e.confirmed_at) last,max(CASE WHEN e.brand_or_legal_sender=?2 THEN COALESCE(e.confirmed_at,l.evidence_at) END) this_sender,
      count(l.id) carried,count(CASE WHEN t.wording_version=?4 THEN 1 END) attested,(SELECT count(*) FROM consent_evidence w JOIN consent_confirmations p ON p.consent_evidence_id=w.id
        WHERE w.destination=?1 AND w.channel='email' AND w.confirmed_at IS NULL AND p.expires_at>?3) open
    FROM consent_evidence e LEFT JOIN incumbent_consent_links l ON l.id=e.id LEFT JOIN consent_attestations t ON t.id=l.attestation_id
    WHERE e.channel='email' AND e.destination=?1 AND (e.confirmed_at IS NOT NULL OR (t.id IS NOT NULL AND t.revoked_at IS NULL AND l.evidence_at<=?3))`)
    .bind(email, sender.displayName, now, plainVersion).first<{ last: number | null; this_sender: number | null; carried: number; attested: number; open: number }>()
  const receiving = found.contact_status === 'subscribed' && found.status === 'subscribed'
  const movedAway = !receiving && found.contact_status === 'subscribed' && found.primary_email !== email
  const state = receiving ? 'subscribed' : said_stop ? 'stopped' : movedAway ? 'moved_to_another_address'
    : consent!.open ? 'waiting_for_confirmation' : undeliverable || blocked ? 'not_receiving' : 'not_subscribed'
  const history = marketingHistory((await db.prepare(`SELECT ${marketingHistorySql} FROM recipient_steps WHERE contact_id=? AND channel='email'`).bind(found.id).first<MarketingHistoryRow>())!)
  const window = marketingFrequencyWindowMs('email', platform.config)
  // Check preferences for the list the person actually joined, including an attested list.
  const latest = await db.prepare(`SELECT e.message_category category FROM consent_evidence e
    LEFT JOIN incumbent_consent_links l ON l.id=e.id LEFT JOIN consent_attestations t ON t.id=l.attestation_id
    WHERE e.channel='email' AND e.destination=? AND e.brand_or_legal_sender=?
      AND (e.confirmed_at IS NOT NULL OR (t.id IS NOT NULL AND t.revoked_at IS NULL AND l.evidence_at<=?))
    ORDER BY e.message_category='newsletter' DESC,COALESCE(e.confirmed_at,l.evidence_at) DESC LIMIT 1`)
    .bind(email, sender.displayName, now).first<{ category: string }>()
  // An imported reader never pressed a link here. Mango holds them from the import on.
  const joined = receiving && (consent!.last || consent!.carried) ? Math.min(consent!.last ?? found.at ?? 0, found.at ?? Infinity) : consent!.last
  const check = await audienceService.recheckHandoffEligibility({ contactId: found.id, channel: 'email', sourceTypes: [], now: new Date(now),
    preferenceCampaign: { messageCategory: latest?.category ?? 'newsletter', senderName: sender.displayName }, ...history, frequencyWindowMs: window })
  const page = await audienceService.preferences.readFor(email, sender.displayName, new Date(now))
  const reason = movedAway ? 'moved-to-another-address' : !check.eligible ? check.reason : receiving && !consent!.this_sender ? 'consent-names-another-sender' : null
  const last = history.lastMarketingAt?.getTime() ?? null
  const until = reason === 'paused-by-recipient' && page.kind === 'ready' ? page.pausedUntil
    : reason === 'frequency-window' && last ? last + window
      : reason === 'recipient-frequency-window' && last && page.kind === 'ready' ? last + page.frequency * 86_400_000 : null
  const change = await audienceService.addressChanges.latest(found.id)
  return {
    on_list: true,
    subscription: { state, since: iso(receiving || said_stop ? found.at ?? found.contact_at : found.at),
      permission: consent!.last ? 'confirmed' : consent!.attested ? 'owner_attested' : consent!.carried ? 'carried_over_from_an_earlier_tool' : 'none', confirmed_at: iso(consent!.last) },
    ...problems,
    ...joinAgain,
    paid_access: await paidAccess(db, found.id, page.kind === 'ready' ? page.topics.filter(topic => topic.checked).map(topic => topic.name) : []),
    last_issues: await lastIssues(db, found.id, joined, platform.config.publicBaseUrl.origin, now),
    next_issue: reason === null ? { would_be_sent: true, says: 'Nothing recorded about this reader stops the next issue. Its own audience still decides.' }
      : { would_be_sent: false, reason, until: iso(until),
          says: reason === 'consent-names-another-sender' ? 'The reader agreed to another sender name. Ask the owner about Settings → Sender identity.'
            : (reason === 'frequency-window' || reason === 'recipient-frequency-window') && history.lastUnclear
              ? `${waits[reason]} The last issue had an unclear outcome and counts as received for that time only.` : waits[reason] ?? 'Mango would leave this reader out.' },
    choices: page.kind === 'ready' ? { topics: page.topics.map(topic => ({ topic: topic.name, on: topic.checked })),
      // What the reader typed on their own page. An address or link in it stays with the owner.
      answers: page.fields.filter(field => field.value).map(field => ({ question: field.label, answer: redact(field.value) })),
      at_most_every_days: page.frequency || null, paused_until: page.pausedUntil > now ? iso(page.pausedUntil) : null,
      offered: { at_most_every_days: page.settings.options.frequencies, pause_days: [30, 60, 90], pause_until: { latest: lastPauseDay(now, page.timeZone), time_zone: page.timeZone } } } : null,
    address_change: change ? { state: change.state === 'owner' ? 'waiting_for_owner' : change.state === 'confirm' ? change.confirmation ?? 'confirmation_not_sent' : change.state,
      asked_at: iso(change.requested_at) } : null,
    contact_url: contactUrl(platform, found.id),
  }
}

export const readerStatus = (desk: () => NewsletterDesk, platform: Platform) => defineTool({
  name: 'mango.subscribers.status',
  title: 'See how one reader stands',
  description: 'Answer a reader who asks "why do I still get this?" or "why did my issue not come?". Pass the address they wrote about. '
    + 'Says whether that address is subscribed and since when, whether paid access is on, what became of the last five issues, what stops the next one and until when, and the choices the reader has. '
    + 'An owner_attested opt-in records the owner’s statement about an earlier sign-up. It has no confirmation time. '
    + 'said_stop, mail_failed, blocked and a missing permission are four different things. Never report one as another. An unclear or unknown outcome stays unknown. '
    + 'With said_stop comes signup_url: if that reader asks to join again, send them this page. '
    + 'A missed issue is never sent twice. When read_online is set, give the reader that page. The answer holds no address.',
  scope: 'subscribers:read',
  readOnly: true,
  // Topic names and issue titles can come from another application or an import.
  untrusted: true,
  classes: ['sensitive'],
  clauses: ['CONT-004', 'CONT-006', 'SURFACE-007'],
  inputSchema: { type: 'object', properties: { email: { ...readerEmail, description: 'The reader’s address. You must already hold it. Mango never looks one up for you.' },
    contact_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Instead of email: the id from mango.outside.list, for a reader whose address you do not hold.' } },
    additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'sensitive', facts: { measure: 1, kind: 'reader_status' } }],
  async run(args, ctx) {
    const db = platform.database.$client
    if ((args.email === undefined) === (args.contact_id === undefined)) throw invalid('Pass either email or contact_id.')
    const email = args.email === undefined
      ? await db.prepare('SELECT email FROM contacts WHERE id=?').bind(args.contact_id).first<string>('email')
      : await address(db, args.email)
    if (!email) throw invalid('Mango has no reader with this contact_id and an email address. The reader may have been erased or merged since.')
    return { result: { ...await standing(desk(), platform, email, ctx.now()), as_of: iso(ctx.now()) } }
  },
})

const batch = 50
export const readerStops = (desk: () => NewsletterDesk, platform: Platform) => defineTool({
  name: 'mango.subscribers.stops',
  title: 'Check who asked not to be written to',
  description: 'Ask before you write to people from another tool. To carry every stop to and from the company’s other tools, use mango.stops.read and mango.stops.take. Pass up to 50 addresses you already hold. '
    + 'Each answer keeps your order: stop is null, or says how far it goes (everything = never write again, marketing_email = the newsletter and other marketing) and since when. '
    + 'null means no stop is recorded. It never means permission. Failed mail and missing permission are not listed as stops. '
    + 'With since, it also counts newer stops at addresses you did not name, by opaque id. With since alone it lists only those. Record a stop from another tool with mango.stops.take.',
  scope: 'subscribers:read',
  readOnly: true,
  classes: ['sensitive'],
  clauses: ['CONT-006', 'CONT-027', 'SURFACE-007'],
  inputSchema: { type: 'object', properties: {
    emails: { type: 'array', items: readerEmail, minItems: 1, maxItems: batch, description: 'Addresses you already hold.' },
    since: { type: 'string', format: 'date-time', description: 'Also count stops asked for from this moment on.' },
  }, additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: args => [{ class: 'sensitive', facts: { measure: (args.emails as string[] | undefined)?.length ?? 1, kind: 'reader_stops' } }],
  async run(args, ctx) {
    if (args.emails === undefined && args.since === undefined) throw invalid('Pass emails, since or both.')
    const db = platform.database.$client, emails = await Promise.all((args.emails as string[] | undefined ?? []).map((email, index) => address(db, email, `emails[${index}]`)))
    const since = args.since === undefined ? undefined : Date.parse(args.since as string)
    if (since !== undefined && !Number.isFinite(since)) throw invalid('Pass since as a UTC time such as 2026-01-31T09:00:00Z.')
    const hashes = await Promise.all(emails.flatMap(stopSpellings).map(email => readerHash(platform, email)))
    const answers = await Promise.all(emails.map(async (email, index) => {
      const [rows, contact] = await Promise.all([emailRestrictions(db, value => readerHash(platform, value), email), db.prepare(`SELECT c.email_status status,c.email_status_at at
        FROM contact_email_addresses a JOIN contacts c ON c.id=a.contact_id WHERE a.email=?`).bind(email).first<{ status: string; at: number }>()])
      const everything = rows.find(row => row.reason === 'reader-stop'), stop = everything ?? rows.find(row => row.kind === 'stop')
        ?? (contact?.status === 'unsubscribed' ? { at: contact.at, reason: 'unsubscribed' } : undefined)
      return { position: index + 1, stop: stop ? { how_far: everything ? 'everything' : 'marketing_email', asked_at: iso(stop.at) } : null }
    }))
    if (since === undefined) return { result: { answers, as_of: iso(ctx.now()) } }
    // Contacts name their hash nowhere, so a stop the reader later lifted is checked on the address when one is still held.
    const { results } = await db.prepare(`SELECT hash,max(at) at,max(everything) everything FROM (
        SELECT o.destination_hash hash,o.occurred_at at,0 everything FROM surviving_opt_outs o WHERE o.channel='email' AND o.occurred_at>=?1 AND ${ownStopSql('o')}
        UNION ALL SELECT destination_hash,asked_at,1 FROM reader_stops WHERE asked_at>=?1)
      WHERE hash NOT IN (SELECT value FROM json_each(?2)) GROUP BY hash ORDER BY at DESC LIMIT 101`)
      .bind(since, JSON.stringify(hashes)).all<{ hash: string; at: number; everything: number }>()
    const others = await Promise.all(results.slice(0, 100).map(async row => ({ id: (await sha256(`reader-stop:${row.hash}`)).slice(0, 16),
      how_far: row.everything ? 'everything' : 'marketing_email', asked_at: iso(row.at) })))
    return { result: { answers, others, more_others: results.length > 100,
      others_note: 'Stops recorded since then at addresses you did not name. The id says nothing about who it is. Ask about the addresses you hold in your other tools until these are accounted for. A reader who signed up again may still be counted here.',
      as_of: iso(ctx.now()) } }
  },
})
