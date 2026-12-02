import type { EmailSizeOptions } from './email-size';
import {sql,eq,and} from 'drizzle-orm';
import type {Database} from '@/core/platform/db/client';
import {createDraft} from './create-draft';
import {campaigns,campaignRevisions,campaignStateTransitions} from './campaign-schema';
import type {DraftComposition} from './draft-composition';
import {ulid} from '@/core/shared/ids';
import {resolveLocalInstant} from '@/core/features/lifecycle/schedule';

export type CalendarMove = { revisionId: string; stepId: string; localScheduledAt: string };

/** Copy the approved records as stored. Review projections can omit ungrounded
 * explanations and do not contain the reusable block placements. */
export async function moveScheduledStep(database: Database, campaignId: string, move: CalendarMove,
  operatorId: string, timezone: string, now: Date) {
  const db = database.$client;
  const campaign = await db.prepare('SELECT 1 FROM campaigns WHERE id = ?').bind(campaignId).first();
  if (!campaign) return undefined;

  const resolved = resolveLocalInstant(move.localScheduledAt, timezone);
  if (resolved.status !== 'resolved') return {kind:'invalid-time' as const, detail:resolved.detail};
  const scheduledAt = Date.parse(resolved.instant);
  const timestamp = now.getTime();
  if (scheduledAt <= timestamp)
    return {kind:'invalid-time' as const, detail:'Choose a time in the future.'};

  const sourceIds = await db.prepare(`SELECT 'step' kind, id FROM campaign_steps WHERE revision_id = ?
    UNION ALL SELECT 'link', id FROM campaign_revision_links WHERE revision_id = ?
    UNION ALL SELECT 'placement', id FROM reusable_email_block_placements WHERE target_kind = 'campaign' AND target_id = ?`)
    .bind(move.revisionId, move.revisionId, move.revisionId)
    .all<{kind:'step' | 'link' | 'placement'; id:string}>();
  const newIds = (kind: 'step' | 'link' | 'placement') =>
    JSON.stringify(Object.fromEntries(sourceIds.results.filter(row => row.kind === kind).map(row => [row.id, ulid()])));
  const revisionId = ulid();
  // Only this insert decides whether the move won. All other writes select
  // through the new revision so a stale request leaves no records behind.
  const writes = await db.batch([
    db.prepare(`INSERT INTO campaign_revisions (
      id, campaign_id, version, state, name, email_subject, subject_test_json, email_body, email_text, preheader, sms_body,
      audience_rule, sender_name, from_email, reply_to_email, sms_sender, physical_address, message_category,
      dormancy_policy_json, inclusion_rule_json, exclusion_rules_json, authored_exclusion_reasons_json,
      source_types_json, tracking_enabled, utm_policy_json, last_editor_operator_id, created_at, updated_at)
      SELECT ?, c.id, (SELECT MAX(version) + 1 FROM campaign_revisions WHERE campaign_id = c.id), 'draft',
        r.name, r.email_subject, r.subject_test_json, r.email_body, r.email_text, r.preheader, r.sms_body,
        r.audience_rule, r.sender_name, r.from_email, r.reply_to_email, r.sms_sender, r.physical_address,
        r.message_category, r.dormancy_policy_json, r.inclusion_rule_json, r.exclusion_rules_json,
        r.authored_exclusion_reasons_json, r.source_types_json, r.tracking_enabled, r.utm_policy_json, ?, ?, ?
      FROM campaigns c JOIN campaign_revisions r ON r.id = c.active_revision_id AND r.campaign_id = c.id
      JOIN campaign_steps s ON s.revision_id = r.id
      WHERE c.id = ? AND r.id = ? AND s.id = ? AND c.state = 'scheduled' AND r.state = 'approved'
        AND s.send_by_at > ? AND s.scheduled_at <> ?
        AND NOT EXISTS (SELECT 1 FROM step_dispatches WHERE revision_id = r.id AND started_at IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM campaign_revisions WHERE campaign_id = c.id AND state = 'draft')`)
      .bind(revisionId, operatorId, timestamp, timestamp, campaignId, move.revisionId, move.stepId, timestamp, scheduledAt),
    db.prepare(`INSERT INTO campaign_steps (
      id, revision_id, sequence, channel, timezone, schedule_mode, scheduled_at, send_by_at, why_this_time, timing_origin,
      created_at, updated_at)
      SELECT ids.value, draft.id, s.sequence, s.channel,
        CASE WHEN s.id = ? THEN ? ELSE s.timezone END, s.schedule_mode,
        CASE WHEN s.id = ? THEN ? ELSE s.scheduled_at END,
        CASE WHEN s.id = ? THEN ? + s.send_by_at - s.scheduled_at ELSE s.send_by_at END,
        CASE WHEN s.id = ? THEN 'Rescheduled by the operator.' ELSE s.why_this_time END,
        CASE WHEN s.id = ? THEN 'operator' ELSE s.timing_origin END, ?, ?
      FROM campaign_steps s JOIN campaign_revisions draft ON draft.id = ?
      JOIN json_each(?) ids ON ids.key = s.id WHERE s.revision_id = ?`)
      .bind(move.stepId, timezone, move.stepId, scheduledAt, move.stepId, scheduledAt,
        move.stepId, move.stepId, timestamp, timestamp, revisionId, newIds('step'), move.revisionId),
    db.prepare(`INSERT INTO campaign_revision_links (id, revision_id, sequence, label, destination_url, created_at, updated_at)
      SELECT ids.value, draft.id, l.sequence, l.label, l.destination_url, ?, ?
      FROM campaign_revision_links l JOIN campaign_revisions draft ON draft.id = ?
      JOIN json_each(?) ids ON ids.key = l.id WHERE l.revision_id = ?`)
      .bind(timestamp, timestamp, revisionId, newIds('link'), move.revisionId),
    db.prepare(`INSERT INTO reusable_email_block_placements (id, block_id, target_kind, target_id, node_id, position, block_json)
      SELECT ids.value, p.block_id, p.target_kind, draft.id, p.node_id, p.position, p.block_json
      FROM reusable_email_block_placements p JOIN campaign_revisions draft ON draft.id = ?
      JOIN json_each(?) ids ON ids.key = p.id WHERE p.target_kind = 'campaign' AND p.target_id = ?`)
      .bind(revisionId, newIds('placement'), move.revisionId),
    db.prepare(`INSERT INTO campaign_state_transitions
      (id, campaign_id, from_state, to_state, actor_type, actor_id, reason, occurred_at, created_at)
      SELECT ?, campaign_id, 'draft', 'draft', 'operator', ?, 'scheduled-edit-created', ?, ?
      FROM campaign_revisions WHERE id = ?`).bind(ulid(), operatorId, timestamp, timestamp, revisionId),
  ]);
  if (writes[0].meta.changes) return {kind:'replacement' as const, campaignId, revisionId};

  const existing = await db.prepare(`SELECT 1 FROM campaign_revisions r JOIN campaigns c ON c.id = r.campaign_id
    WHERE c.id = ? AND c.state = 'scheduled' AND c.active_revision_id = ? AND r.state = 'draft'`)
    .bind(campaignId, move.revisionId).first();
  return {kind:existing ? 'existing-draft' as const : 'stale' as const};
}

/** Ownership is decided in the same transaction as the editable copy, against
 * the durable dispatch-start record used by replacement approval. */
export async function editSchedule(database:Database,campaignId:string,composition:DraftComposition,operatorId:string,sizeOptions:EmailSizeOptions={}) {
  const created=await createDraft(database,composition,operatorId,({campaignId:temporary,revisionId})=>[
    database.update(campaignRevisions).set({dormancyPolicyJson:sql`(SELECT r.dormancy_policy_json FROM campaigns c JOIN campaign_revisions r ON r.id=c.active_revision_id WHERE c.id=${campaignId})`,campaignId,version:sql`(SELECT COALESCE(MAX(version),0)+1 FROM campaign_revisions WHERE campaign_id=${campaignId})`})
      .where(and(eq(campaignRevisions.id,revisionId),sql`EXISTS(SELECT 1 FROM campaigns c WHERE c.id=${campaignId} AND c.state='scheduled'
        AND NOT EXISTS(SELECT 1 FROM step_dispatches d WHERE d.revision_id=c.active_revision_id AND d.started_at IS NOT NULL))`)),
    database.update(campaignStateTransitions).set({campaignId,reason:'scheduled-edit-created'})
      .where(and(eq(campaignStateTransitions.campaignId,temporary),sql`EXISTS(SELECT 1 FROM campaign_revisions WHERE id=${revisionId} AND campaign_id=${campaignId})`)),
    database.delete(campaigns).where(and(eq(campaigns.id,temporary),sql`EXISTS(SELECT 1 FROM campaign_revisions WHERE id=${revisionId} AND campaign_id=${campaignId})`)),
  ],sizeOptions);
  const owner=await database.$client.prepare('SELECT campaign_id FROM campaign_revisions WHERE id=?').bind(created.revisionId).first<{campaign_id:string}>();
  return {...created,campaignId:owner!.campaign_id,kind:owner!.campaign_id===campaignId?'replacement' as const:'fork' as const};
}
