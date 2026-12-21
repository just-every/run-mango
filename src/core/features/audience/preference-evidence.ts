import { welcomeProjection, welcomeSnapshot, type WelcomeCopy } from './welcome-evidence'
import type { Platform } from '@/core/shared/platform'
import { sha256 } from '@/core/shared/ids'
import { hmacSha256 } from '@/core/platform/crypto'
import { recipientOptOutSql, recipientSuppressionSql } from './public-resubscribe-policy'
import { senderWriteGuard, type SenderWriteAuthority } from '../settings/sender-authority'
import { effectiveRole } from '../auth/product-roles'
import type { AudienceDependencies } from './service'

export type Installation = NonNullable<Platform['agentInstallation']>
export type Reader = { sponsor: string; agent: string; client: string; consent: string }
export type Anchor = {
  subject: string
  business: string; created: number; recorded: number
  contact: string; address: string; destination: string; sender: string; topic: string; merges: number
}
type Snapshot = Anchor & {
  contactStatus: string; addressStatus: string; topicAt: number | null; unsubscribeAt: number | null
  suppressionAt: number | null; restrictionAt: number | null; confirmedAt: number | null
  pausedUntil: number | null; statusAt: number | null
}

// The same sender and category as the preference center. Never follow a merge,
// resolve a detached address or fall back to a segment's display name.
export const anchor = `b.owner_id subject, json_extract(b.document,'$.business') business, c.created_at created, e.created_at recorded,
  e.contact_id contact, a.id address, e.destination, e.brand_or_legal_sender sender,
  e.message_category topic, (SELECT count(*) FROM contact_merges WHERE survivor_contact_id=c.id) merges`
// Signed settings precede policy. Either document can change during a request.
// Require both bindings in the same snapshot at issuance and on every read.
export const evidenceSource = (joins = '') => `FROM consent_evidence e JOIN contacts c ON c.id=e.contact_id AND c.merge_lock IS NULL
  JOIN contact_email_addresses a ON a.contact_id=c.id AND a.email=e.destination
  JOIN bs_settings b ON b.singleton=1 AND b.stopped=0
  JOIN agent_door_agents g ON g.id=?8 AND g.sponsor=?7 AND g.revoked=0
  JOIN oa_operators n ON n.id=g.sponsor AND n.role='owner' AND n.status='active'
  LEFT JOIN operator_product_roles r ON r.operator_id=n.id
  JOIN agent_door_state d ON d.id=1 AND d.local_paused=0
    AND json_extract(d.envelope,'$.paused')=0 AND json_extract(d.envelope,'$.document') IS NOT NULL
    AND json_extract(d.envelope,'$.exp')*1000>max(?6,unixepoch('subsec')*1000)
    AND NOT EXISTS(SELECT 1 FROM json_each(d.envelope,'$.revoked.agents') WHERE value=g.id)
    AND NOT EXISTS(SELECT 1 FROM json_each(d.envelope,'$.revoked.consents') WHERE value=?9)
    AND json_extract(d.envelope,'$.business')=json_extract(b.document,'$.business')
    AND json_extract(d.envelope,'$.iss')=?3 AND json_extract(b.document,'$.iss')=?3
    AND json_extract(d.envelope,'$.sub')=?4 AND json_extract(b.document,'$.sub')=?4
    AND json_extract(d.envelope,'$.aud')=?5 AND json_extract(b.document,'$.aud')=?5
  ${joins}
  WHERE ${effectiveRole}='owner' AND b.owner_id=json_extract(b.document,'$.owner_id')
    AND n.id=(SELECT o.id FROM oa_operators o LEFT JOIN oa_bootstrap boot ON boot.claim_id=o.id
      WHERE o.role='owner' ORDER BY boot.claim_id IS NULL,o.created_at,o.id LIMIT 1)
    AND e.id=?1 AND e.channel='email' AND trim(e.brand_or_legal_sender)<>'' AND trim(e.message_category)<>''
  AND NOT EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending')`

// Read all current restrictions and the latest affirmative confirmation in one snapshot.
// As in newerConfirmedConsent, only a later Mango-confirmed capture can
// supersede a retained withdrawal. Imported times alone cannot do that.
const snapshot = `WITH restrictions AS (
  SELECT occurred_at, reason, ${recipientOptOutSql} AS recipient
  FROM surviving_opt_outs WHERE destination_hash=?2 AND channel='email'
), captures AS (
  SELECT x.id, x.contact_id, x.occurred_at, x.confirmed_at, x.brand_or_legal_sender, x.message_category
  FROM consent_evidence seed
  JOIN consent_evidence x ON x.contact_id=seed.contact_id AND x.destination=seed.destination AND x.channel='email'
  WHERE seed.id=?1 AND x.confirmation_required=1 AND x.confirmed_at BETWEEN x.occurred_at AND ?6
    AND trim(x.brand_or_legal_sender)<>'' AND trim(x.message_category)<>''
    AND trim(x.frequency_disclosure)<>'' AND trim(x.destination_jurisdiction)<>''
    AND trim(x.capture_source)<>'' AND trim(x.capture_method) NOT IN ('','incumbent-held')
    AND trim(x.consent_text)<>'' AND trim(x.consent_version)<>''
    AND NOT EXISTS (SELECT 1 FROM incumbent_consent_links l WHERE l.id=x.id)
), verified AS (
  SELECT x.id, x.occurred_at FROM captures x
  JOIN consent_confirmations proof ON proof.consent_evidence_id=x.id AND proof.contact_id=x.contact_id
    AND proof.channel='email' AND proof.confirmed_at=x.confirmed_at
)
SELECT ${anchor}, c.email_status contactStatus, a.channel_status addressStatus,
  CASE WHEN a.channel_status='suppressed' THEN a.channel_status_at
       WHEN c.email_status='suppressed' THEN c.email_status_at END statusAt,
  (SELECT occurred_at FROM subscriber_topic_opt_outs WHERE contact_id=c.id
    AND sender=e.brand_or_legal_sender AND topic=e.message_category) topicAt,
  (SELECT paused_until FROM subscriber_preferences WHERE contact_id=c.id AND paused_until>?6) pausedUntil,
  (SELECT max(occurred_at) FROM restrictions WHERE reason<>'erasure-opt-out' AND recipient
    AND NOT EXISTS (SELECT 1 FROM verified WHERE verified.occurred_at>restrictions.occurred_at)
    AND NOT EXISTS (SELECT 1 FROM contact_suppressions s WHERE s.destination_hash=?2 AND s.channel='email'
      AND s.cause=restrictions.reason AND NOT ${recipientSuppressionSql})) unsubscribeAt,
  (SELECT max(occurred_at) FROM restrictions) restrictionAt,
  (SELECT max(occurred_at) FROM contact_suppressions WHERE destination_hash=?2 AND channel='email') suppressionAt,
  (SELECT max(x.confirmed_at) FROM captures x
    WHERE x.brand_or_legal_sender=e.brand_or_legal_sender AND x.message_category=e.message_category
    AND NOT EXISTS (SELECT 1 FROM restrictions WHERE NOT recipient OR occurred_at>=x.occurred_at
      OR NOT EXISTS (SELECT 1 FROM verified WHERE verified.id=x.id))) confirmedAt
  ${evidenceSource()}`

export const identity = (row: Anchor) => sha256(JSON.stringify([
  row.business, row.subject, row.contact, row.created, row.address, row.destination, row.sender, row.topic, row.recorded, row.merges,
]))
const instant = (ms: number) => new Date(ms).toISOString()
const purpose = (installation: Installation, reader: Reader, list: string, welcome: boolean) =>
  sha256(JSON.stringify([welcome ? 'mango.welcome.v1' : 'mango.preference.v2', installation, reader.sponsor, reader.agent, reader.client, reader.consent, list]))

export const parameters = (site: Installation, reader: Reader, now: number) =>
  [site.issuer, site.id, site.origin, now, reader.sponsor, reader.agent, reader.consent]

export function preferenceEvidence(db: D1Database, dependencies: () => AudienceDependencies, kind: 'preference' | 'welcome' = 'preference') {
  const welcome = kind === 'welcome'
  return {
    async issue(installation: Installation, reader: Reader, contact: string, evidence: string, session: SenderWriteAuthority) {
      const select = db.prepare(`SELECT ${anchor} ${evidenceSource()} AND c.id=?2 AND ${senderWriteGuard}`)
        .bind(evidence, contact, ...parameters(installation, reader, Date.now()), session.sessionId, reader.sponsor, session.version, Date.now())
      const row = await select.first<Anchor>()
      if (!row) return null
      const { contactHashSalt, publicTokens } = dependencies()
      const list_ref = await hmacSha256(contactHashSalt, JSON.stringify([
        welcome ? crypto.randomUUID() : 'email-list', installation, row.business, row.subject, reader.sponsor, reader.agent,
        reader.client, reader.consent, row.sender, row.topic,
      ]))
      const expires = new Date(Date.now() + 86_400_000)
      const hash = await sha256(`${contactHashSalt}:${row.destination}`)
      const id = JSON.stringify([evidence, await identity(row), hash, expires.valueOf()])
      const subscriber_ref = await publicTokens.issuePublicToken(id, await purpose(installation, reader, list_ref, welcome), expires)
      // Signing can yield to a withdrawal, merge, erasure or change of owner.
      if (JSON.stringify(await select.first()) !== JSON.stringify(row) || Date.now() >= expires.valueOf()) return null
      return { list_ref, subscriber_ref, expires_at: expires.toISOString() }
    },

    async read(installation: Installation, reader: Reader, list: string, reference: string, now: number) {
      const { publicTokens, contactHashSalt } = dependencies()
      const claims = await publicTokens.verifyPublicToken(reference, await purpose(installation, reader, list, welcome))
      if (!claims) return null
      const [evidence, binding, hash, expires] = JSON.parse(claims.id) as [string, string, string, number]
      const select = db.prepare(snapshot).bind(evidence, hash, ...parameters(installation, reader, now))
      const row = await select.first<Snapshot>()
      if (!row || binding !== await identity(row) || hash !== await sha256(`${contactHashSalt}:${row.destination}`)) return null
      if (welcome) {
        const query = db.prepare(welcomeSnapshot(anchor, evidenceSource())).bind(evidence, row.destination, ...parameters(installation, reader, now))
        // Revalidate the anchor and every selected copy together, including
        // an empty result. A withdrawal must never look like empty history.
        const capture = async () => {
          const [known, copies] = await db.batch([select, query])
          if (JSON.stringify(known.results[0]) !== JSON.stringify(row)) return null
          return copies.results as WelcomeCopy[]
        }
        const rows = await capture()
        if (!rows || Date.now() >= expires) return null
        const current = async () => JSON.stringify(await capture()) === JSON.stringify(rows) && Date.now() < expires
        return { evidence: welcomeProjection(rows, now), current }
      }
      // The door calls currentScopes after native execution and after audit.
      // Withhold a changed snapshot, never substitute new evidence on a retry.
      const current = async () => JSON.stringify(await select.first()) === JSON.stringify(row) && Date.now() < expires
      return { evidence: project(row, now), current }
    },
  }
}

function project(row: Snapshot, now: number) {
  const statuses = [row.addressStatus, row.contactStatus]
  const suppression = row.suppressionAt !== null ? { source: 'email_suppression', at: instant(row.suppressionAt) }
    : statuses.includes('suppressed') ? { source: 'channel_status', at: row.statusAt === null ? null : instant(row.statusAt) } : null
  const confirmedAt = !suppression && statuses.every(status => status === 'subscribed') ? row.confirmedAt : null
  const restriction = confirmedAt === null && (row.restrictionAt !== null || statuses.includes('unsubscribed'))
  const preference = row.topicAt !== null ? { state: 'unsubscribed', source: 'sender_topic', at: instant(row.topicAt) }
    : row.unsubscribeAt !== null ? { state: 'unsubscribed', source: 'email_opt_out', at: instant(row.unsubscribeAt) }
    : confirmedAt !== null ? { state: 'confirmed_subscription',
      source: row.restrictionAt === null ? 'confirmation_required_consent' : 'mango_reconfirmation', at: instant(confirmedAt) }
    : { state: 'unknown', source: null, at: null }
  return { as_of: instant(now), preference, suppression,
    other_restriction: restriction && row.unsubscribeAt === null,
    paused_until: row.pausedUntil === null ? null : instant(row.pausedUntil) }
}
