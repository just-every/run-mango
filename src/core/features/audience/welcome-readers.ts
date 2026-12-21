import { base64UrlEncode } from '@/core/platform/crypto'
import { sha256 } from '@/core/shared/ids'
import { effectiveRole } from '../auth/product-roles'
import { senderWriteGuard, type SenderWriteAuthority } from '../settings/sender-authority'
import { anchor, confirmedCapture, evidenceSource, identity, parameters, type Anchor, type Installation, type Reader } from './preference-evidence'
import { recipientOptOutSql } from './public-resubscribe-policy'
import type { AudienceDependencies } from './service'
import { welcomeProjection, welcomeSnapshot, type WelcomeCopy } from './welcome-evidence'

const managerId = (site: Installation, r: Reader) =>
  sha256(JSON.stringify(['mango.welcome.readers', site, r.sponsor, r.agent, r.client, r.consent]))
const pairPurpose = (site: Installation, r: Reader, list: string) =>
  sha256(JSON.stringify(['mango.welcome.v1', site, r.sponsor, r.agent, r.client, r.consent, list]))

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

// Moving a manager to named readers permanently closes the old pair path,
// including outstanding approvals. The marker survives withdrawal and restore.
const legacy = `NOT EXISTS (SELECT 1 FROM lifecycle_audit_entries
  WHERE entity_type='setting' AND entity_id=?10 AND action='welcome.readers')`
const legacySource = `${evidenceSource()} AND ${legacy} AND ${consenting('?2')}`
const member = evidenceSource(`JOIN welcome_readers m ON m.evidence_id=e.id AND m.contact_id=c.id
  AND m.address_id=a.id AND m.business=json_extract(b.document,'$.business')`,
  'm.grant_digest=?1 AND m.position=?2') + ' AND ' + consenting('m.destination_hash')

export function welcomeEvidence(db: D1Database, dependencies: () => AudienceDependencies) {
  const hash = (email: string) => sha256(`${dependencies().contactHashSalt}:${email}`)

  async function observe(source: string, args: (string | number)[], client: string, now: number,
    pair?: { binding: string; expires: number }) {
    const select = db.prepare(`SELECT ${anchor}, e.id evidence, e.confirmed_at confirmed,
      ${pair ? '?2' : 'm.destination_hash'} AS destinationHash ${source}`).bind(...args)
    const query = db.prepare(welcomeSnapshot(anchor, source)).bind(...args, client)
    // Check even empty history in the same transaction as membership, then
    // repeat the entire snapshot through collection and the final audit.
    const capture = async () => {
      const [known, copies] = await db.batch([select, query])
      return { row: known.results[0] as (Anchor & { destinationHash: string }) | undefined, rows: copies.results as WelcomeCopy[] }
    }
    const saved = await capture()
    if (!saved.row || saved.row.destinationHash !== await hash(saved.row.destination)) return null
    if (pair && (pair.binding !== await identity(saved.row) || Date.now() >= pair.expires)) return null
    const current = async () => JSON.stringify(await capture()) === JSON.stringify(saved)
      && (!pair || Date.now() < pair.expires)
    return { evidence: welcomeProjection(saved.rows, now), current }
  }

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
        writes.push(db.prepare(`WITH matches AS MATERIALIZED (
          SELECT named.key+1 position, json_extract(b.document,'$.business') business,
            e.id evidence, c.id contact, a.id address, json_extract(named.value,'$.hash') destination_hash
          ${evidenceSource("JOIN json_each(?1) named ON json_extract(named.value,'$.email')=a.email", 'e.brand_or_legal_sender=?2')}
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
      return observe(member, [digest, position, ...parameters(site, reader, now)], reader.client, now)
    },

    async issue(site: Installation, reader: Reader, contact: string, evidence: string, session: SenderWriteAuthority) {
      const destination = await db.prepare("SELECT destination FROM consent_evidence WHERE id=? AND contact_id=? AND channel='email'")
        .bind(evidence, contact).first<string>('destination')
      if (!destination) return null
      const digest = await hash(destination)
      const select = db.prepare(`SELECT ${anchor} ${legacySource} AND c.id=? AND a.email=? AND ${senderWriteGuard}`)
        .bind(evidence, digest, ...parameters(site, reader, Date.now()), await managerId(site, reader),
          contact, destination, session.sessionId, reader.sponsor, session.version, Date.now())
      const row = await select.first<Anchor>()
      if (!row) return null
      const list_ref = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)))
      const expires = new Date(Date.now() + 86_400_000)
      const id = JSON.stringify([evidence, await identity(row), digest, expires.valueOf()])
      const subscriber_ref = await dependencies().publicTokens.issuePublicToken(id, await pairPurpose(site, reader, list_ref), expires)
      if (JSON.stringify(await select.first()) !== JSON.stringify(row) || Date.now() >= expires.valueOf()) return null
      return { list_ref, subscriber_ref, expires_at: expires.toISOString() }
    },

    async read(site: Installation, reader: Reader, list: string, reference: string, now: number) {
      const claims = await dependencies().publicTokens.verifyPublicToken(reference, await pairPurpose(site, reader, list))
      if (!claims) return null
      const [evidence, binding, destination, expires] = JSON.parse(claims.id) as [string, string, string, number]
      return observe(legacySource,
        [evidence, destination, ...parameters(site, reader, now), await managerId(site, reader)],
        reader.client, now, { binding, expires })
    },
  }
}
