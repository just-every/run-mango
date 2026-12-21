import type { NativeBatch } from '../agent-door/native-batch'
import { ulid } from '@/core/shared/ids';

export const draftDiscardConflict = 'Only the current draft of an unscheduled campaign without a booked sponsor can be discarded.';

/** Retain the saved content and close its approval path in the same write. */
export async function discardDraft(db: D1Database, campaignId: string, revision: { revisionId: string; savedAt: number },
  actor: { type: 'operator' | 'agent'; id: string }, batch: NativeBatch = db.batch.bind(db)) {
  const { revisionId, savedAt } = revision;
  const time = Date.now();
  const auditId = ulid(time);
  const key = `draft.discarded:${revisionId}`;
  const wroteDiscard = 'EXISTS (SELECT 1 FROM lifecycle_audit_entries WHERE id = ?)';
  const [, , , , , , receipt] = await batch([
    db.prepare(`INSERT INTO lifecycle_audit_entries
      (id, operation_key, entity_type, entity_id, action, actor_type, actor_id, detail_json, occurred_at, created_at)
      SELECT ?, ?, 'campaign', c.id, 'draft.discarded', ?, ?, json_object('revisionId', r.id, 'savedAt', r.updated_at, 'name', r.name), ?, ?
      FROM campaigns c JOIN campaign_revisions r ON r.id = c.active_revision_id AND r.campaign_id = c.id
      WHERE c.id = ? AND c.state = 'draft' AND r.id = ? AND r.state = 'draft' AND r.updated_at = ?
        AND NOT EXISTS (SELECT 1 FROM newsletter_sponsorships WHERE campaign_id = c.id)
      ON CONFLICT(operation_key) DO NOTHING`)
      .bind(auditId, key, actor.type, actor.id, time, time, campaignId, revisionId, savedAt),
    db.prepare(`UPDATE campaigns SET state = 'cancelled', cancelled_at = ?, updated_at = ?
      WHERE id = ? AND ${wroteDiscard}`).bind(time, time, campaignId, auditId),
    db.prepare(`UPDATE campaign_revisions SET state = 'discarded'
      WHERE campaign_id = ? AND state = 'draft' AND ${wroteDiscard}`).bind(campaignId, auditId),
    db.prepare(`INSERT INTO campaign_state_transitions
      (id, campaign_id, from_state, to_state, actor_type, actor_id, reason, occurred_at, created_at)
      SELECT ?, ?, 'draft', 'cancelled', ?, ?, 'draft-discarded', ?, ? WHERE ${wroteDiscard}`)
      .bind(ulid(time), campaignId, actor.type, actor.id, time, time, auditId),
    db.prepare(`UPDATE proposals SET state = 'dismissed', updated_at = ? WHERE state = 'proposed'
      AND id = (SELECT proposal_id FROM campaigns WHERE id = ?) AND ${wroteDiscard}`).bind(time, campaignId, auditId),
    db.prepare(`INSERT INTO proposal_transitions (id, proposal_id, from_state, to_state, actor_id, reason, occurred_at, created_at)
      SELECT ?, proposal_id, 'proposed', 'dismissed', ?, 'Draft discarded', ?, ?
      FROM campaigns WHERE id = ? AND changes() = 1 AND ${wroteDiscard}`)
      .bind(ulid(time), actor.id, time, time, campaignId, auditId),
    db.prepare(`SELECT 1 FROM lifecycle_audit_entries
      WHERE operation_key = ? AND entity_id = ? AND json_extract(detail_json, '$.savedAt') = ?`).bind(key, campaignId, savedAt),
  ]);
  return receipt.results.length === 1;
}
