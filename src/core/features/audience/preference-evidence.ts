import type { Platform } from '@/core/shared/platform'
import { sha256 } from '@/core/shared/ids'
import { hmacSha256 } from '@/core/platform/crypto'
import { recipientOptOutSql, recipientSuppressionSql } from './public-resubscribe-policy'
import type { AudienceDependencies } from './service'

type Installation = NonNullable<Platform['agentInstallation']>
export type Anchor = {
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
export const anchor = `json_extract(b.document,'$.business') business, c.created_at created, e.created_at recorded,
  e.contact_id contact, a.id address, e.destination, e.brand_or_legal_sender sender,
  e.message_category topic, (SELECT count(*) FROM contact_merges WHERE survivor_contact_id=c.id) merges`
// The first signed policy and native settings can arrive independently.
// Require both bindings in the same snapshot at issuance and on every read.
export const source = `FROM consent_evidence e JOIN contacts c ON c.id=e.contact_id AND c.merge_lock IS NULL
  JOIN contact_email_addresses a ON a.contact_id=c.id AND a.email=e.destination
  JOIN bs_settings b ON b.singleton=1 AND b.stopped=0
  JOIN agent_door_state d ON d.id=1
    AND json_extract(d.envelope,'$.business')=json_extract(b.document,'$.business')
    AND json_extract(d.envelope,'$.iss')=?3 AND json_extract(b.document,'$.iss')=?3
    AND json_extract(d.envelope,'$.sub')=?4 AND json_extract(b.document,'$.sub')=?4
    AND json_extract(d.envelope,'$.aud')=?5 AND json_extract(b.document,'$.aud')=?5
  WHERE e.id=?1 AND e.channel='email' AND trim(e.brand_or_legal_sender)<>'' AND trim(e.message_category)<>''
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
  ${source}`

export const identity = (row: Anchor) => sha256(JSON.stringify([
  row.business, row.contact, row.created, row.address, row.destination, row.sender, row.topic, row.recorded, row.merges,
]))
const instant = (ms: number) => new Date(ms).toISOString()
const purpose = (installation: Installation, sponsor: string, agent: string, list: string) =>
  JSON.stringify(['mango.preference.v1', installation, sponsor, agent, list])

// A continued handoff is an opaque locator with a separate domain. Neither
// half of an ordinary handoff participates in it, even for the same list.
export async function continuedPair(secret: string, installation: Installation, sponsor: string, agent: string,
  consent: string, locator: string, evidence: string, row: Anchor) {
  const list_ref = await hmacSha256(secret, JSON.stringify([
    'continued-list', installation, row.business, sponsor, agent, consent, locator, row.sender, row.topic,
  ]))
  const proof = await hmacSha256(secret, JSON.stringify(['continued-reader', list_ref, evidence, await identity(row)]))
  return { list_ref, subscriber_ref: 'continued.' + locator + '.' + proof }
}

export function preferenceEvidence(db: D1Database, dependencies: () => AudienceDependencies) {
  return {
    async issue(installation: Installation, sponsor: string, agent: string, contact: string, evidence: string) {
      const row = await db.prepare(`SELECT ${anchor} ${source} AND c.id=?2`)
        .bind(evidence, contact, installation.issuer, installation.id, installation.origin).first<Anchor>()
      if (!row) return null
      const { contactHashSalt, publicTokens } = dependencies()
      const list_ref = await hmacSha256(contactHashSalt, JSON.stringify(['email-list', installation, row.business, sponsor, agent, row.sender, row.topic]))
      const expires = new Date(Date.now() + 86_400_000)
      const hash = await sha256(`${contactHashSalt}:${row.destination}`)
      const id = JSON.stringify([evidence, await identity(row), hash])
      const subscriber_ref = await publicTokens.issuePublicToken(id, purpose(installation, sponsor, agent, list_ref), expires)
      return { list_ref, subscriber_ref, expires_at: expires.toISOString() }
    },

    async read(installation: Installation, sponsor: string, agent: string, list: string, reference: string, now: number, consent: string) {
      const { publicTokens, contactHashSalt } = dependencies()
      if (reference.startsWith('continued.')) {
        const locator = reference.split('.')[1]
        const selection = await db.prepare(`SELECT g.evidence,e.destination FROM preference_access g
          JOIN consent_evidence e ON e.id=g.evidence
          WHERE g.locator=? AND g.sponsor=? AND g.agent=? AND g.consent=? AND g.ended IS NULL`)
          .bind(locator, sponsor, agent, consent).first<{ evidence: string; destination: string }>()
        if (!selection) return null
        const hash = await sha256(contactHashSalt + ':' + selection.destination)
        const row = await db.prepare(snapshot + ` AND e.destination=?7 AND EXISTS (
          SELECT 1 FROM preference_access g WHERE g.evidence=e.id AND g.locator=?8 AND g.ended IS NULL)`)
          .bind(selection.evidence, hash, installation.issuer, installation.id, installation.origin, now,
            selection.destination, locator).first<Snapshot>()
        if (!row) return null
        const expected = await continuedPair(contactHashSalt, installation, sponsor, agent, consent, locator, selection.evidence, row)
        return list === expected.list_ref && reference === expected.subscriber_ref ? project(row, now) : null
      }
      const claims = await publicTokens.verifyPublicToken(reference, purpose(installation, sponsor, agent, list))
      if (!claims) return null
      const [evidence, binding, hash] = JSON.parse(claims.id) as [string, string, string]
      const row = await db.prepare(snapshot)
        .bind(evidence, hash, installation.issuer, installation.id, installation.origin, now).first<Snapshot>()
      if (!row || binding !== await identity(row) || hash !== await sha256(`${contactHashSalt}:${row.destination}`)) return null
      return project(row, now)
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
