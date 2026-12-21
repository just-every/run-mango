import { base64UrlEncode } from '@/core/platform/crypto'
import { sha256 } from '@/core/shared/ids'
import { effectiveRole } from '../auth/product-roles'
import { senderWriteGuard, type SenderWriteAuthority } from '../settings/sender-authority'
import { anchor, confirmedCapture, evidenceSource, parameters, type Anchor, type Installation, type Reader } from './preference-evidence'
import { recipientOptOutSql } from './public-resubscribe-policy'
import type { AudienceDependencies } from './service'
import { welcomeProjection, welcomeSnapshot, type WelcomeCopy } from './welcome-evidence'

// One D1 string binding for the entire selection. At 320 ASCII bytes per
// normalized email plus a 64-byte hex digest and JSON, 4,000 take 1,628,001
// bytes, below D1's 2 MB value limit. https://developers.cloudflare.com/d1/platform/limits/
export const welcomeReaderLimit = 4_000

const managerId = (site: Installation, r: Reader) =>
  sha256(JSON.stringify(['mango.welcome.readers', site, r.sponsor, r.agent, r.client, r.consent]))

// Require this capture's affirmative evidence. A different capture, list or
// address cannot supply the confirmation. Only a later native confirmation
// can supersede a surviving recipient withdrawal for a new delegation.
const consenting = (hash: string) => `
  e.message_category='newsletter' AND ${confirmedCapture('e')}
  AND c.email_status='subscribed' AND a.channel_status='subscribed'
  AND NOT EXISTS (SELECT 1 FROM subscriber_topic_opt_outs WHERE contact_id=c.id
    AND sender=e.brand_or_legal_sender AND topic=e.message_category)
  AND NOT EXISTS (SELECT 1 FROM subscriber_preferences WHERE contact_id=c.id AND paused_until>?6)
  AND NOT EXISTS (SELECT 1 FROM contact_suppressions WHERE channel='email' AND destination_hash=${hash})
  AND NOT EXISTS (SELECT 1 FROM surviving_opt_outs WHERE channel='email' AND destination_hash=${hash}
    AND (NOT ${recipientOptOutSql} OR occurred_at>=e.occurred_at OR NOT EXISTS (
      SELECT 1 FROM consent_confirmations proof WHERE proof.consent_evidence_id=e.id
        AND proof.contact_id=c.id AND proof.channel='email' AND proof.confirmed_at=e.confirmed_at)))`

const member = evidenceSource(`JOIN welcome_readers m ON m.evidence_id=e.id AND m.contact_id=c.id
  AND m.address_id=a.id AND m.business=json_extract(b.document,'$.business')`,
  'm.grant_digest=?1 AND m.position=?2') + ' AND ' + consenting('m.destination_hash')

export function welcomeEvidence(db: D1Database, dependencies: () => AudienceDependencies) {
  const hash = (email: string) => sha256(`${dependencies().contactHashSalt}:${email}`)

  return {
    async delegate(site: Installation, reader: Reader, session: SenderWriteAuthority,
      selection: { sender: string; readers: string[] } | null) {
      const manager = await managerId(site, reader)
      const welcome_ref = 'wr_' + base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
      const digest = await sha256(JSON.stringify([manager, welcome_ref]))
      const event = crypto.randomUUID(), now = Date.now()
      const writes: D1PreparedStatement[] = []
      if (selection) {
        const named = await Promise.all(selection.readers.map(async email => ({ email, hash: await hash(email) })))
        // One set operation. Require exactly one match at every position before
        // replacing anything. The owner session and policy are live at insertion.
        // Drive the indexed destination lookup from the ordered input. A plain
        // JOIN can rescan the entire JSON array for every consent in the store.
        const source = evidenceSource('', 'e.brand_or_legal_sender=?2',
          "json_each(?1) named CROSS JOIN consent_evidence e ON e.destination=json_extract(named.value,'$.email')")
        writes.push(db.prepare(`WITH matches AS MATERIALIZED (
          SELECT named.key+1 position, json_extract(b.document,'$.business') business,
            e.id evidence, c.id contact, a.id address, json_extract(named.value,'$.hash') destination_hash
          ${source}
          AND ${consenting("json_extract(named.value,'$.hash')")} AND ${senderWriteGuard}
          GROUP BY named.key HAVING count(*)=1)
          INSERT INTO welcome_readers(manager,grant_digest,position,business,evidence_id,contact_id,address_id,destination_hash)
          SELECT ?,?,position,business,evidence,contact,address,destination_hash FROM matches
          WHERE (SELECT count(*) FROM matches)=json_array_length(?1)`)
          .bind(JSON.stringify(named), selection.sender, ...parameters(site, reader, now),
            session.sessionId, reader.sponsor, session.version, now, manager, digest))
      }
      // Audit exactly the admitted write in this transaction. Withdrawal
      // needs a live owner but remains possible without a current agent.
      const guard = selection ? 'EXISTS(SELECT 1 FROM welcome_readers WHERE grant_digest=?)'
        : `EXISTS(SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
            WHERE n.id=? AND n.role='owner' AND n.status='active' AND ${effectiveRole}='owner' AND ${senderWriteGuard})`
      writes.push(db.prepare(`INSERT INTO lifecycle_audit_entries
        (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'operator',?,'welcome.readers','setting',?,json_object('readers',?),?,? WHERE ${guard}`)
        .bind(event, event, reader.sponsor, manager, selection?.readers.length ?? 0, now, now,
          ...(selection ? [digest] : [reader.sponsor, session.sessionId, reader.sponsor, session.version, now])),
        db.prepare(`DELETE FROM welcome_readers WHERE manager=? AND grant_digest<>?
          AND EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?)`).bind(manager, digest, event))
      const results = await db.batch(writes)
      if (!results.at(-2)?.meta.changes) return null
      return selection ? { welcome_ref } : { withdrawn: true }
    },

    async named(site: Installation, reader: Reader, reference: string, position: number, now: number) {
      const digest = await sha256(JSON.stringify([await managerId(site, reader), reference]))
      const args = [digest, position, ...parameters(site, reader, now)]
      const select = db.prepare(`SELECT ${anchor}, e.id evidence, e.confirmed_at confirmed,
        m.destination_hash AS destinationHash ${member}`).bind(...args)
      const query = db.prepare(welcomeSnapshot(anchor, member)).bind(...args, reader.client)
      // Check even empty history in the same transaction as membership, then
      // repeat the entire snapshot through collection and the final audit.
      const capture = async () => {
        const [known, copies] = await db.batch([select, query])
        return { row: known.results[0] as (Anchor & { destinationHash: string }) | undefined, rows: copies.results as WelcomeCopy[] }
      }
      const saved = await capture()
      if (!saved.row || saved.row.destinationHash !== await hash(saved.row.destination)) return null
      const current = async () => JSON.stringify(await capture()) === JSON.stringify(saved)
      return { evidence: welcomeProjection(saved.rows, now), current }
    },
  }
}
