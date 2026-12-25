import type { NativeBatch } from '@/core/features/agent-door/native-batch';
import { campaignApprovalPolicy, campaignApprovalRestriction, separateCampaignApprover } from '@/core/features/auth/campaign-approval-policy';
import type { Platform } from '@/core/shared/platform';
import { ulid } from '@/core/shared/ids';
import { extendableCopy } from './late-copies';
import { admitted, installationValues } from './schedule-authority';
import { localWords } from './send-window';

/** Only the agent that scheduled a letter may ask for more time for it, with a decision of its own. */
const sameAgentGuard = `EXISTS (SELECT 1 FROM agent_door_audit d ${admitted('running')}
  AND (d.id=? AND d.agent=? AND a.sponsor=? AND json_extract(d.row,'$.resource.id')=c.active_revision_id)
  AND EXISTS (SELECT 1 FROM campaign_approval_requests ar
    JOIN agent_door_audit original ON ar.idempotency_key='agent-schedule:' || original.id
    JOIN agent_door_relay prior ON prior.decision_id=original.id
    WHERE ar.campaign_id=c.id AND ar.revision_id=c.active_revision_id AND ar.operator_id=a.sponsor AND original.agent=d.agent
      AND prior.business=membership.business AND json_extract(original.row,'$.tool')='mango.issues.schedule'))`;

export type LaterSendBy = {
  campaignId: string; revisionId: string; stepId: string; sendBy: number; operatorId: string; idempotencyKey: string;
  agent?: { batch: NativeBatch; id: string; name: string; executionId: string; approvedBy: string[] };
};

/** A new yes to an approved letter that needs more time. It moves the end of the copies that still wait before their own
 * end, and nothing else: the approved text and list, what left, what is unknown and what already ended stay as they are. */
export async function allowLaterSendBy(platform: Platform, input: LaterSendBy) {
  const db = platform.database.$client, now = Date.now(), id = ulid(now), key = `later-send-by:${input.idempotencyKey}`, { agent } = input;
  const step = await db.prepare(`SELECT s.timezone zone,r.last_editor_operator_id editor FROM campaign_steps s JOIN campaign_revisions r ON r.id=s.revision_id
    WHERE s.id=? AND r.id=? AND r.campaign_id=?`).bind(input.stepId, input.revisionId, input.campaignId).first<{ zone: string; editor: string | null }>();
  if (!step) return { kind: 'not_found' as const };
  const restriction = (await campaignApprovalPolicy(db)).enabled && campaignApprovalRestriction(step.editor, input.operatorId);
  if (restriction) return { kind: 'conflict' as const, detail: restriction };
  const copies = `FROM recipient_steps r WHERE r.step_id=? AND ${extendableCopy} AND r.send_by_at>? AND r.send_by_at<?`;
  const chosen = [input.stepId, now, input.sendBy], recorded = 'EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?)';
  const statements = [
    db.prepare(`INSERT INTO lifecycle_audit_entries (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'campaign-revision',r.id,'later-send-by-allowed',?,?,json_set(?,'$.from',COALESCE(s.dispatch_until,s.send_by_at),'$.copies',(SELECT count(*) ${copies})),?,?
      FROM campaigns c JOIN campaign_revisions r ON r.id=c.active_revision_id JOIN campaign_steps s ON s.revision_id=r.id
      WHERE c.id=? AND r.id=? AND s.id=? AND r.state='approved' AND c.state IN ('scheduled','dispatching','paused')
        AND EXISTS(SELECT 1 ${copies}) AND ${agent ? sameAgentGuard : separateCampaignApprover}
      ON CONFLICT(operation_key) DO NOTHING`)
      .bind(id, key, agent ? 'agent' : 'operator', agent?.id ?? input.operatorId,
        JSON.stringify({ stepId: input.stepId, to: input.sendBy, sendBy: localWords(input.sendBy, step.zone),
          ...(agent ? { agent: agent.name, for: input.operatorId, schedule: { executionId: agent.executionId, approvedBy: agent.approvedBy } } : {}) }),
        ...chosen, now, now, input.campaignId, input.revisionId, input.stepId, ...chosen,
        ...(agent ? [null, ...installationValues(platform.agentInstallation), agent.executionId, agent.id, input.operatorId] : [input.operatorId, input.operatorId])),
    // The approved time stays in send_by_at, which the approval's digest covers.
    db.prepare(`UPDATE campaign_steps SET dispatch_until=MAX(COALESCE(dispatch_until,send_by_at),?) WHERE id=? AND ${recorded}`).bind(input.sendBy, input.stepId, id),
    db.prepare(`UPDATE recipient_steps SET reconcile_until=reconcile_until+?-send_by_at,send_by_at=?,updated_at=?
      WHERE id IN (SELECT r.id ${copies}) AND ${recorded}`).bind(input.sendBy, input.sendBy, now, ...chosen, id),
  ];
  const results = await (agent ? agent.batch(statements) : db.batch(statements)), moved = results[2]!.meta.changes;
  if (moved) return { kind: 'allowed' as const, copies: moved };
  // The same request again: its yes is already in force.
  const before = await db.prepare(`SELECT json_extract(detail_json,'$.copies') copies FROM lifecycle_audit_entries
    WHERE operation_key=? AND entity_id=? AND json_extract(detail_json,'$.stepId')=? AND json_extract(detail_json,'$.to')=?`)
    .bind(key, input.revisionId, input.stepId, input.sendBy).first<{ copies: number }>();
  return before ? { kind: 'allowed' as const, copies: before.copies } 
    : { kind: 'conflict' as const, detail: 'Nothing was changed. No copy of this letter waits any more that this time could still reach. Reload the page to see who got it.' };
}
