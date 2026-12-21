import { base64UrlEncode } from '@/core/platform/crypto'
import { sha256 } from '@/core/shared/ids'
import { anchor, identity, evidenceSource, type Anchor, type Installation, type Reader, parameters } from './preference-evidence'
import { senderWriteGuard, type SenderWriteAuthority } from '../settings/sender-authority'
import type { AudienceDependencies } from './service'

type Capture = Anchor & {
  method: string; captured: number; requested: number; digest: string; requestHash: string
  disclosure: string; version: string; origin: string; captureLink: string
}
type Facts = Capture & {
  authorized: number | null; deferred: number | null; acknowledged: number | null
  confirmed: number | null; outcome: string | null; started: number | null; matches: number
}

// Reuse the live Business, address, merge and erasure guards. Bind one native
// request, never the latest capture for this address or the current publication.
const capture = `SELECT ${anchor}, e.capture_method method, e.occurred_at captured,
  e.consent_text disclosure, e.consent_version version, e.capture_source origin,
  coalesce(landing.page_id, form.id) captureLink, signup.destination_hash requestHash, q.sent_at requested, q.token_digest digest,
  CASE WHEN q.confirmed_at=e.confirmed_at THEN q.confirmed_at END confirmed,
  h.created_at authorized, deferral.occurred_at deferred, ack.occurred_at acknowledged
  ${evidenceSource(`
  JOIN audience_signup_requests signup ON signup.id=e.id AND signup.created_at=e.occurred_at
  JOIN consent_confirmations q ON q.consent_evidence_id=e.id AND q.contact_id=e.contact_id
    AND q.id=e.id||'_confirmation' AND q.channel='email'
  LEFT JOIN signup_landing_captures landing ON landing.consent_id=e.id
  LEFT JOIN signup_form_captures form ON form.evidence_id=e.id
  LEFT JOIN consent_handoff_claims h ON h.id=q.id AND h.contact_id=e.contact_id
  LEFT JOIN contact_history deferral ON deferral.id=q.id||':deferred' AND deferral.contact_id=e.contact_id AND deferral.kind='confirmation-deferred'
  LEFT JOIN contact_history ack ON ack.id=e.id||'_handoff' AND ack.contact_id=e.contact_id AND ack.kind='confirmation-handed-off'
  `)}
  AND e.message_category='newsletter' AND e.confirmation_required=1
  AND ((e.capture_method='landing-page' AND landing.page_id IS NOT NULL AND form.id IS NULL)
    OR (e.capture_method='hosted-signup-form' AND form.confirmation_required=1 AND landing.page_id IS NULL))`

// A view can be reused, and a repeat or refusal answers 202 without a
// capture. Require exactly one recorded POST and one capture for the view,
// counting captures whose evidence link was severed on erasure. Each recorded
// submission commits with its hourly event. Any event bucket for this view's
// dimensions since it was shown that exceeds the recorded POSTs includes one
// an earlier Worker did not record, so this view stays unknown. Repeat the
// same check inside every disclosure snapshot, including approved collection.
const oneForm = `SELECT f.id FROM signup_form_views v JOIN signup_form_captures f ON f.view_id=v.id
  WHERE v.receipt=? AND v.page=? AND f.page=v.page AND f.device=v.device AND f.source=v.source
    AND NOT EXISTS (SELECT 1 FROM signup_form_captures other WHERE other.view_id=v.id AND other.id<>f.id)
    AND (SELECT count(*) FROM signup_form_uses u WHERE u.view_id=v.id)=1
    AND NOT EXISTS (SELECT 1 FROM signup_form_events e WHERE e.kind='submission' AND e.hour>=v.viewed_at/3600000
      AND e.device=v.device AND e.page=v.page AND e.source=v.source AND e.experiment=v.experiment AND e.variant=v.variant
      AND e.count<>(SELECT count(*) FROM signup_form_uses u JOIN signup_form_views w ON w.id=u.view_id
        WHERE u.submission=1 AND u.hour=e.hour AND w.device=e.device AND w.page=e.page AND w.source=e.source
          AND w.experiment=e.experiment AND w.variant=e.variant))`

const attemptDigest = (hex: string) => base64UrlEncode(Uint8Array.from(hex.match(/../g)!, byte => parseInt(byte, 16)))

// The ledger stores SHA-256 in hex. The email cost writer uses base64url
// of those same bytes. Match the complete provider-qualified attempt key.
const snapshot = (guard = '') => `WITH selected AS (${capture} ${guard}), costs AS (
  SELECT outcome, occurred_at FROM external_cost_facts
  WHERE campaign_id IS NULL AND recipient_step_id IS NULL AND operation='confirmation-handoff' AND model_or_channel='email'
    AND id='handoff:'||provider||':consent-confirmation:'||?2||':attempt:'||substr(id,-36)
    AND substr(id,-36) GLOB '????????-????-4???-[89ab]???-????????????'
    AND substr(id,-36) NOT GLOB '*[^a-f0-9-]*'
  LIMIT 2
) SELECT selected.*, costs.* FROM selected CROSS JOIN
  (SELECT count(*) matches, min(outcome) outcome, min(occurred_at) started FROM costs) costs`

const binding = async (row: Capture) => sha256(JSON.stringify([await identity(row), row.method,
  row.captureLink, row.captured, row.requested, row.digest, row.requestHash, row.disclosure, row.version, row.origin]))
const purpose = (site: Installation, reader: Reader, list: string) =>
  sha256(JSON.stringify(['mango.confirmation.v1', site, reader.sponsor, reader.agent, reader.client, reader.consent, list]))

export function confirmationEvidence(db: D1Database, dependencies: () => AudienceDependencies) {
  return {
    async issue(site: Installation, reader: Reader, contact: string, evidence: string, session: SenderWriteAuthority) {
      const select = db.prepare(`${capture} AND c.id=?2 AND ${senderWriteGuard}`)
        .bind(evidence, contact, ...parameters(site, reader, Date.now()), session.sessionId, reader.sponsor, session.version, Date.now())
      const row = await select.first<Capture>()
      if (!row || !/^[a-f0-9]{64}$/.test(row.digest)) return null
      const { publicTokens, contactHashSalt } = dependencies()
      if (row.requestHash !== await sha256(`${contactHashSalt}:signup-email:${row.destination}`)) return null
      const list_ref = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
      const expires = new Date(Date.now() + 86_400_000)
      const digest = attemptDigest(row.digest)
      const id = JSON.stringify([evidence, await binding(row), digest, expires.valueOf()])
      const subscriber_ref = await publicTokens.issuePublicToken(id, await purpose(site, reader, list_ref), expires)
      if (JSON.stringify(await select.first()) !== JSON.stringify(row) || Date.now() >= expires.valueOf()) return null
      return { list_ref, subscriber_ref, expires_at: expires.toISOString() }
    },
    async trace(site: Installation, reader: Reader, receipt: string, embedded: boolean, now: number) {
      const page = embedded ? 'Embedded /subscribe' : '/subscribe'
      // Resolve only the request and cost key. Never filter by destination.
      const request = await db.prepare(`SELECT f.evidence_id evidence, q.token_digest digest
        FROM signup_form_captures f JOIN consent_confirmations q ON q.id=f.evidence_id||'_confirmation'
        WHERE f.id=(${oneForm})`).bind(receipt, page).first<{ evidence: string; digest: string }>()
      if (!request || !/^[a-f0-9]{64}$/.test(request.digest)) return null
      const select = db.prepare(snapshot(`AND form.id=(${oneForm}) AND e.capture_source=?
        AND e.occurred_at >= (SELECT viewed_at FROM signup_form_views WHERE id=form.view_id)
        AND form.confirmed_at IS e.confirmed_at AND q.confirmed_at IS e.confirmed_at
        AND q.sent_at BETWEEN e.occurred_at AND ?6 AND q.token_digest=?`))
        .bind(request.evidence, attemptDigest(request.digest), ...parameters(site, reader, now),
          receipt, page, new URL('/subscribe', site.origin).href, request.digest)
      const row = await select.first<Facts>()
      if (!row || row.requestHash !== await sha256(`${dependencies().contactHashSalt}:signup-email:${row.destination}`)) return null
      const current = async () => JSON.stringify(await select.first()) === JSON.stringify(row)
      return { evidence: project(row, now), current }
    },
    async read(site: Installation, reader: Reader, list: string, reference: string, now: number) {
      const { publicTokens, contactHashSalt } = dependencies()
      const claims = await publicTokens.verifyPublicToken(reference, await purpose(site, reader, list))
      if (!claims) return null
      const [evidence, expected, digest, expires] = JSON.parse(claims.id)
      const select = db.prepare(snapshot()).bind(evidence, digest, ...parameters(site, reader, now))
      const row = await select.first<Facts>()
      if (!row || expected !== await binding(row)
        || row.requestHash !== await sha256(`${contactHashSalt}:signup-email:${row.destination}`)) return null
      const current = async () => JSON.stringify(await select.first()) === JSON.stringify(row) && Date.now() < expires
      return { evidence: project(row, now), current }
    },
  }
}

function project(row: Facts, now: number) {
  const time = (ms: number | null) => ms !== null && ms >= row.captured && ms <= now ? new Date(ms).toISOString() : null
  const settled = row.matches === 1 ? row.outcome : null
  // A prepared cost and even the attempted history marker precede pacing.
  // Only a settled attempt or positive acknowledgment proves a handoff.
  const outcome = () => {
    if (row.matches > 1 || (row.matches === 1 && !time(row.started))) return 'unknown'
    if (row.deferred !== null) {
      const unsent = !settled || settled === 'not-sent' || settled === 'prepared'
      return unsent && time(row.deferred) && row.authorized === null && row.acknowledged === null ? 'deferred' : 'unknown'
    }
    if (!time(row.authorized)) return 'unknown'
    if (row.acknowledged !== null) {
      const consistent = !settled || settled === 'prepared' || settled === 'accepted'
      return consistent && time(row.acknowledged) ? 'accepted' : 'unknown'
    }
    if (settled === 'accepted' || settled === 'rejected') return settled
    return settled === 'unknown' ? 'uncertain' : 'unknown'
  }
  const transport = outcome()
  const attempts = transport === 'unknown' ? null : transport === 'deferred' ? 0 : 1
  return {
    as_of: new Date(now).toISOString(), surface: row.method === 'landing-page' ? 'published_page' : 'subscribe',
    captured_at: time(row.captured), requested_at: time(row.requested), transport, attempts,
    attempt_started_at: attempts === 1 ? time(row.started) : null,
    acceptance_recorded_at: transport === 'accepted' ? time(row.acknowledged) : null,
    deferred_at: transport === 'deferred' ? time(row.deferred) : null,
    confirmed_at: time(row.confirmed),
  }
}
