import { ulid } from '@/core/shared/ids';
import type { Platform } from '@/core/shared/platform';
import { withErasureWriteFence } from './erasure/write-fence';
import { createSegmentEvaluator } from './segment-evaluation';
import { savedSegmentColumns, type SavedSegment } from './segments';

type CheckedSegment = SavedSegment & { checkedAt: number | null };
type Transition = { id: string; contactId: string; kind: 'segment-joined' | 'segment-left' };

async function recordedMembers(db: D1Database, segmentId: string) {
  const { results } = await db.prepare(`
    SELECT contact_id FROM (
      SELECT contact_id, kind, row_number() OVER (PARTITION BY contact_id ORDER BY occurred_at DESC, id DESC) AS latest
      FROM contact_history
      WHERE kind IN ('segment-joined', 'segment-left')
        AND json_extract(CASE WHEN json_valid(detail) THEN detail END, '$.segmentId') = ?
    ) WHERE latest = 1 AND kind = 'segment-joined'`).bind(segmentId).all<{ contact_id: string }>();
  return new Set(results.map(row => row.contact_id));
}

async function recordEvaluation(db: D1Database, segment: CheckedSegment, generation: number, at: number, changes: Transition[]) {
  const expected = `id = ? AND membership_checked_at IS ?
    AND name = ? AND inclusion_rule_json = ? AND exclusion_rules_json = ?
    AND (SELECT generation FROM audience_source_authority WHERE id = 1) = ?`;
  const version = [segment.id, segment.checkedAt, segment.name, segment.inclusionRuleJson, segment.exclusionRulesJson, generation];
  const detail = JSON.stringify({ segmentId: segment.id, segmentName: segment.name });
  const statements: D1PreparedStatement[] = [];
  for (let offset = 0; offset < changes.length; offset += 500) {
    statements.push(db.prepare(`
      INSERT INTO contact_history (id, contact_id, kind, detail, occurred_at, created_at, updated_at)
      SELECT json_extract(j.value, '$.id'), c.id, json_extract(j.value, '$.kind'), ?, ?, ?, ?
      FROM json_each(?) j JOIN contacts c ON c.id = json_extract(j.value, '$.contactId')
      WHERE c.merge_lock IS NULL AND EXISTS (SELECT 1 FROM audience_segments WHERE ${expected})
    `).bind(detail, at, at, at, JSON.stringify(changes.slice(offset, offset + 500)), ...version));
  }
  // Commit events and advance the watermark together. A competing evaluation or
  // a changed rule/source invalidates the batch, so the next tick reads fresh facts.
  statements.push(db.prepare(`UPDATE audience_segments SET membership_checked_at = ? WHERE ${expected}`).bind(at, ...version));
  await db.batch(statements);
}

export async function reconcileSegmentMembership(platform: Platform, now: Date) {
  const db = platform.database.$client;
  const at = now.getTime();
  await withErasureWriteFence(db, async () => {
    const { results: segments } = await db.prepare(`
      SELECT ${savedSegmentColumns}, membership_checked_at AS checkedAt
      FROM audience_segments WHERE membership_checked_at IS NULL OR membership_checked_at < ? ORDER BY id
    `).bind(at).all<CheckedSegment>();
    const evaluator = createSegmentEvaluator(platform, now);
    for (const segment of segments) {
      const generation = await evaluator.repository.sourceGeneration();
      const evaluation = await evaluator.prepare(segment);
      const changes: Transition[] = [];
      if (evaluation.status === 'available') {
        const previous = await recordedMembers(db, segment.id);
        for (const contact of await evaluation.members()) {
          if (!previous.delete(contact.id)) changes.push({ id: ulid(at), contactId: contact.id, kind: 'segment-joined' });
        }
        for (const contactId of previous) changes.push({ id: ulid(at), contactId, kind: 'segment-left' });
      }
      // Unavailable sources preserve the last known membership and emit no exits.
      await recordEvaluation(db, segment, generation, at, changes);
    }
  });
}
