import type { Platform } from '@/core/shared/platform'
import { ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { nativeBatch, type NativeBatch } from './native-batch'
import { managedSegment, segmentConflict, type SegmentRecord } from './segment-changes'
import { exactSegment, segmentAuthority } from './segment-authority'
import { latestHandover } from './segment-handover'

export async function draftSegment(platform: Platform, ctx: ToolContext, args: Record<string, unknown>, replay = false) {
  if (!args.segment_revision && !args.handover_id) return null
  if (!args.segment_revision || !args.audience_id || args.signup_cohort || String(args.audience_id).startsWith('signup:')) {
    throw new ToolRefusal('invalid_arguments', 'Pass a saved segment ID and its revision together.', { field: 'segment_revision' })
  }
  const record = await managedSegment(platform, ctx, String(args.audience_id), args.handover_id, 'campaigns:write')
  if (!record.current || (!replay && record.revision !== args.segment_revision)) throw segmentConflict()
  return record
}

// The campaign service can spend time preparing content after the read.
// Fence the copy, its receipt and any approval marker in the same batch.
export function segmentDraftBatch(platform: Platform, ctx: ToolContext, record: SegmentRecord, handover: unknown): NativeBatch {
  const decision = segmentAuthority(platform, ctx, record.steward.business, record.id, 'mango.issues.draft')
  const exact = exactSegment(record)
  const latest = handover ? ` AND (${latestHandover})=?` : ''
  const guard = ctx.db.prepare(`SELECT json_extract('[]','$[segment_changed') WHERE NOT (
    ${decision.sql} AND ${exact.sql}${latest}) IS TRUE`)
    .bind(...decision.bindings, ...exact.bindings, ...(handover ? [record.id, handover] : []))
  return async statements => {
    try {
      return (await nativeBatch(ctx)([...statements, guard])).slice(0, -1)
    } catch (error) {
      if (error instanceof Error && error.message.includes('$[segment_changed')) throw segmentConflict()
      throw error
    }
  }
}
