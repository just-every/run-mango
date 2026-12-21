import { nativeBatch } from './native-batch'
import { sha256, stableJson, ulid } from '@/core/shared/ids'
import type { Platform } from '@/core/shared/platform'
import { ToolRefusal, type ToolContext, type UndoContext } from '../../../vendor/base/agent-door/index.ts'
import { latestSegmentReceipt, savedSegmentColumns, segmentWrite, type SavedSegment, type SegmentDefinition } from '../audience/segment-store'
import { withErasureWriteFence } from '../audience/erasure/write-fence'
import { segmentAuthority, segmentInstallation } from './segment-authority'
import { latestHandover, permitsHandover, type HandoverScope } from './segment-handover'
import { checkedDefinition } from './segment-definition'

type Steward = { agent: string; sponsor: string; business: string; installation: string }
type Receipt = { handoverId?: string; steward: Steward; before: SegmentDefinition | null; digest: string }
type Entry = { id: string; occurred_at: number; detail_json: string }
export type SegmentRecord = { editedUnder?: string; id: string; revision: string; at: number; steward: Steward; current: SavedSegment | null; before: SegmentDefinition | null }

export function segmentConflict() {
  return new ToolRefusal('revision_conflict', 'This segment is missing, belongs to another agent, or has changed.',
    { next: 'Inspect the exact ID with mango.segments.preview or ask the owner to check the staff editor and Activity.' })
}

// A receipt identifies one specific version including its native bytes. A staff
// edit, deletion, or erasure of either side must never be undone by a stale write.
const fingerprint = (id: string, current: SavedSegment | null, before: SegmentDefinition | null) =>
  sha256(stableJson({ id, current, before }))

export async function segmentRecord(platform: Platform, id: string): Promise<SegmentRecord> {
  const db = platform.database.$client
  const [receipts, segments] = await db.batch([
    db.prepare(`SELECT id,occurred_at,detail_json FROM lifecycle_audit_entries WHERE id=(${latestSegmentReceipt})`).bind(id),
    db.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments WHERE id=?`).bind(id),
  ])
  const entry = receipts.results[0] as Entry | undefined
  const current = (segments.results[0] as SavedSegment | undefined) ?? null
  if (!entry) throw segmentConflict()
  const { steward, digest, before, handoverId } = JSON.parse(entry.detail_json) as Receipt
  const paired = await segmentInstallation(platform)
  if (!steward || !paired || (!current && !before) || steward.business !== paired.business
    || steward.installation !== paired.installation || digest !== await fingerprint(id, current, before)) throw segmentConflict()
  return { id, revision: entry.id, at: entry.occurred_at, steward, current, before, editedUnder: handoverId }
}

export async function managedSegment(platform: Platform, ctx: ToolContext | UndoContext, id: string,
  handover?: unknown, scope?: HandoverScope) {
  const record = await segmentRecord(platform, id)
  if (!ctx.agent) return record
  if (record.steward.sponsor !== ctx.person.id) throw segmentConflict()
  if (handover === undefined) {
    if (record.steward.agent !== ctx.agent.id) throw segmentConflict()
  } else if (typeof handover !== 'string' || !await permitsHandover(platform, record, handover, ctx, scope)) {
    throw segmentConflict()
  }
  return record
}

export async function changeSegment(platform: Platform, ctx: ToolContext | UndoContext,
  target: { id: string; revision: string; handoverId?: string } | null, change: SegmentDefinition | 'retire' | 'reverse') {
  const db = platform.database.$client
  return withErasureWriteFence(db, async () => {
    const handoverId = target?.handoverId
    const prior = target && await managedSegment(platform, ctx, target.id, handoverId, 'segments:write')
    if (handoverId && (change === 'retire' || (change === 'reverse' && prior?.editedUnder !== handoverId))) throw segmentConflict()
    if (prior?.revision !== target?.revision || (prior && !prior.current && change !== 'reverse')) throw segmentConflict()
    let steward = prior?.steward
    if (!steward) {
      const paired = await segmentInstallation(platform)
      if (!paired || !ctx.agent || typeof change === 'string') throw segmentConflict()
      steward = { agent: ctx.agent.id, sponsor: ctx.person.id, ...paired }
    }
    const id = prior?.id ?? ulid()
    const at = Math.max(ctx.now(), (prior?.at ?? 0) + 1)
    const requested = change === 'reverse' ? prior?.before ?? null : change === 'retire' ? null : change
    const next = requested && await checkedDefinition(db, requested, at)
    const expected = prior?.current
    const current = next && { id, ...next, createdAt: expected?.createdAt ?? at, updatedAt: at }
    const before = expected ? { name: expected.name, inclusionRuleJson: expected.inclusionRuleJson, exclusionRulesJson: expected.exclusionRulesJson } : null
    const revision = crypto.randomUUID()
    const detail = { steward, before, handoverId, digest: await fingerprint(id, current, before), previous: prior?.revision,
      reversed: change === 'reverse', approvedBy: 'approvers' in ctx ? ctx.approvers.map(person => person.id) : [] }
    const action = !current ? 'retired' : expected ? 'edited' : prior ? 'restored' : 'created'
    const operation = 'operationId' in ctx ? ctx.operationId : revision
    const authority = segmentAuthority(platform, ctx, steward.business, prior?.id)
    if (handoverId) {
      authority.sql += ` AND (${latestHandover})=? AND (${latestSegmentReceipt})=? AND created_by=?`
      authority.bindings.push(id, handoverId, id, prior!.revision, 'agent:' + steward.agent)
    }
    const batch = ctx.agent ? nativeBatch(ctx) : db.batch.bind(db)
    const [written] = await batch([
      segmentWrite(db, id, next, at, { authority,
        ...(expected ? { expected } : { creator: 'agent:' + steward.agent, restoreReceipt: prior?.revision }) }),
      db.prepare(`INSERT INTO lifecycle_audit_entries
        (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'audience-segment',?,?,?,?,?,?,? WHERE changes()=1`)
        .bind(revision, 'segment:' + operation, id, 'segment.' + action, ctx.agent ? 'agent' : 'operator',
          ctx.agent?.id ?? ctx.person.id, JSON.stringify(detail), at, at),
    ])
    if (!written.meta.changes) throw segmentConflict()
    return { segment_id: id, revision, action, active: !!current, saved_at: at }
  })
}
