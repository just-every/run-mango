import { agentDelegation, currentDelegation, delegationFrom, delegationSchema, latestDelegation } from './agent-delegation';
import {Hono} from 'hono';
import {z} from 'zod';

import {senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged} from '@/core/features/settings/sender-authority';
import type {Platform} from '@/core/shared/platform';
import {ulid} from '@/core/shared/ids';

import {hasPermission, productRoles, type Capability} from './permissions';
import {effectiveRole} from './product-roles';
import type {AuthVariables} from './routes';

export const approvalPolicyEnabled = 'EXISTS(SELECT 1 FROM campaign_approval_policy WHERE id=1 AND enabled=1)';
// Match the campaign review's active draft or the latest editable replacement.
export const campaignDraftForReview = `(SELECT draft.id FROM campaign_revisions draft
  WHERE draft.campaign_id=c.id AND draft.state='draft'
  ORDER BY (draft.id=c.active_revision_id) DESC,draft.version DESC LIMIT 1)`;
export const activeProductOperators = `oa_operators n JOIN operators p ON p.id=n.id
  LEFT JOIN operator_product_roles r ON r.operator_id=n.id`;
const activeWithPermission = (capability: Capability) => {
  const roles = productRoles.filter(role => hasPermission(role, capability)).map(role => `'${role}'`).join(',');
  return `n.status='active' AND ${effectiveRole} IN (${roles})`;
};
export const eligibleCampaignReviewer = activeWithPermission('campaign.approve');
export const eligibleCampaignRequester = activeWithPermission('draft.write');

// Used inside the authoritative approval INSERT. A policy or role change
// while external checks are running takes effect at the write.
export const separateCampaignApprover = `(NOT ${approvalPolicyEnabled} OR (
  r.last_editor_operator_id <> ? AND EXISTS (
    SELECT 1 FROM ${activeProductOperators} WHERE n.id=? AND ${eligibleCampaignReviewer}
  )
))`;

export async function campaignApprovalPolicy(db: D1Database) {
  const row = await db.prepare('SELECT enabled FROM campaign_approval_policy WHERE id=1').first<{enabled:number}>();
  return {enabled: row?.enabled === 1};
}

// Read both owner choices in one snapshot, including installations without a delegation event.
export async function campaignSchedulingSettings(db: D1Database) {
  const row = await db.prepare(`SELECT ${approvalPolicyEnabled} enabled, a.id, a.detail_json
    FROM (SELECT (${currentDelegation}) choice) LEFT JOIN lifecycle_audit_entries a ON a.id=choice`)
    .first<{enabled:number; id:string|null; detail_json:string|null}>();
  if (!row) throw new Error('Campaign settings unavailable');
  return {enabled:row.enabled===1, delegation:delegationFrom(row)};
}

export function campaignApprovalRestriction(lastEditor: string | null, operatorId: string) {
  if (!lastEditor) return 'Save the draft with an operator account before requesting a second-person approval.';
  if (lastEditor === operatorId) return 'A different operator must approve the revision you last saved.';
}

export function campaignApprovalPolicyRoutes(platform: Platform) {
  const routes = new Hono<{Variables:AuthVariables}>();
  const db = platform.database.$client;
  const settings = () => campaignSchedulingSettings(db);
  routes.get('/settings/campaign-approval', async c => c.json(await settings()));
  routes.put('/settings/campaign-approval', async c => {
    const parsed = z.union([z.object({enabled:z.boolean()}).strict(), z.object({delegation:delegationSchema, expectedId:z.string().min(1).max(64)}).strict()]).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({error:'invalid_request'},400);
    try {
      const operatorId = c.get('operator').id;
      const authority = await senderWriteAuthority(platform, c.req.raw, operatorId);
      const now = Date.now(), auditId = ulid(now);
      const ownerGuard = `EXISTS(SELECT 1 FROM ${activeProductOperators}
        WHERE n.id=? AND n.status='active' AND ${effectiveRole}='owner')`;
      const guard = `${senderWriteGuard} AND ${ownerGuard}`;
      const values = [authority.sessionId, operatorId, authority.version, now, operatorId];
      if ('delegation' in parsed.data) {
        const current = await agentDelegation(db);
        const {expectedId, delegation} = parsed.data;
        if (expectedId !== current.id) return c.json({error:'delegation_changed'},409);
        if (current.subjectTests === delegation.subjectTests && current.retrospective === delegation.retrospective) {
          return c.json(await settings());
        }
        const write = await db.prepare(`INSERT INTO lifecycle_audit_entries
          (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
          SELECT ?,?,'operator',?,'campaign.delegation-changed','setting','agent-delegation',
            json_set(?,'$.business',json_extract(document,'$.business')),
            MAX(?,COALESCE((SELECT occurred_at+1 FROM lifecycle_audit_entries WHERE id=(${latestDelegation})),0)),?
          FROM bs_settings WHERE singleton=1 AND stopped=0 AND json_extract(document,'$.business') IS NOT NULL
            AND COALESCE((${currentDelegation}),'disabled')=? AND ${guard}`)
          .bind(auditId,auditId,operatorId,JSON.stringify({delegation}),now,now,expectedId,...values).run();
        if (!write.meta.changes) return c.json({error:'active_business_and_owner_required'},403);
        return c.json(await settings());
      }
      const enabled = Number(parsed.data.enabled);
      const [admission] = await db.batch([
        db.prepare(`SELECT 1 WHERE ${guard}`).bind(...values),
        db.prepare(`INSERT INTO lifecycle_audit_entries
          (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
          SELECT ?,?,'operator',?,'campaign.approval-policy-changed','setting','campaign-approval',?,?,?
          WHERE ${guard} AND COALESCE((SELECT enabled FROM campaign_approval_policy WHERE id=1),0)<>?`)
          .bind(auditId,auditId,operatorId,JSON.stringify(parsed.data),now,now,...values,enabled),
        db.prepare(`INSERT INTO campaign_approval_policy (id,enabled,updated_at,operator_id)
          SELECT 1,?,?,? WHERE EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?)
          ON CONFLICT(id) DO UPDATE SET enabled=excluded.enabled,updated_at=excluded.updated_at,operator_id=excluded.operator_id`)
          .bind(enabled,now,operatorId,auditId),
      ]);
      if (!admission.results.length) return c.json({error:'authority_changed'},403);
      return c.json(await settings());
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({error:'authority_changed'},403);
      throw error;
    }
  });
  return routes;
}
