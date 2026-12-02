import {Hono} from 'hono';
import {z} from 'zod';
import type {createCampaignService} from '@/core/features/campaigns/service';
import {senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged} from '@/core/features/settings/sender-authority';
import type {Platform} from '@/core/shared/platform';
import {ulid} from '@/core/shared/ids';

import {currentApprovalRequest, eligibleNoticeRecipient, sendApprovalRequestMail} from './approval-request-mail';
import {approvalReviewLink} from './approval-review-link';
import {activeProductOperators, approvalPolicyEnabled, campaignApprovalRestriction, campaignDraftForReview, eligibleCampaignRequester, eligibleCampaignReviewer} from './campaign-approval-policy';
import type {AuthVariables} from './routes';

export function approvalRequestRoutes(platform: Platform, campaigns: Pick<ReturnType<typeof createCampaignService>, 'review'>) {
  const routes = new Hono<{Variables:AuthVariables}>();
  const db = platform.database.$client;

  routes.get('/campaign-approval-requests', async c => {
    const rows = (await db.prepare(`SELECT c.id AS campaignId,v.id AS revisionId,v.updated_at AS savedAt,v.name,
      (SELECT display_name FROM operators WHERE id=v.last_editor_operator_id) AS requester
      FROM campaign_approval_notices m
      ${currentApprovalRequest} AND m.operator_id=? AND ${eligibleNoticeRecipient}
      ORDER BY a.occurred_at DESC LIMIT 20`)
      .bind(c.get('operator').id).all<{campaignId:string;revisionId:string;savedAt:number;name:string;requester:string|null}>()).results;
    return c.json({requests:rows.map(row => ({...row, href:approvalReviewLink(row.campaignId,row.revisionId,row.savedAt)}))});
  });

  routes.get('/campaigns/:id/approval-requests', async c => {
    const savedAt = c.req.query('savedAt') ?? null;
    if (savedAt !== null && !/^\d+$/.test(savedAt)) return c.json({error:'invalid_request'},400);
    const rows = (await db.prepare(`SELECT a.entity_id AS revisionId,a.occurred_at AS requestedAt,o.display_name AS operator,a.detail_json AS detailJson
      FROM lifecycle_audit_entries a LEFT JOIN operators o ON o.id=a.actor_id
      JOIN campaign_revisions v ON v.id=a.entity_id WHERE v.campaign_id=? AND a.action='campaign.approval-requested'
        AND (? IS NULL OR a.operation_key='approval-request:' || v.id || ':' || ?)
      ORDER BY a.occurred_at DESC LIMIT 10`).bind(c.req.param('id'),savedAt,savedAt)
      .all<{revisionId:string;requestedAt:number;operator:string|null;detailJson:string}>()).results;
    return c.json({requests:rows.map(({detailJson,...entry}) => ({...entry, blockedHosts:JSON.parse(detailJson).blockedHosts??[]}))});
  });

  routes.post('/campaigns/:id/request-approval', async c => {
    const body = z.object({revisionId:z.string().min(1),savedAt:z.number().int().nonnegative().optional()})
      .strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({error:'invalid_request'},400);
    const campaignId = c.req.param('id'), actor = c.get('operator').id, {revisionId,savedAt} = body.data;
    let authority;
    try {
      authority = await senderWriteAuthority(platform,c.req.raw,actor);
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({error:'authority_changed'},403);
      throw error;
    }
    // Resolve hosts and editor from the saved review, never from client input.
    const review = await campaigns.review(campaignId);
    const revision = review?.revision;
    if (!revision || revision.id !== revisionId || revision.state !== 'draft') return c.json({error:'revision_not_draft'},409);
    const version = revision.updatedAt.getTime();
    if (savedAt !== undefined && savedAt !== version) return c.json({error:'stale_revision'},409);
    const key = `approval-request:${revisionId}:${version}`, now = Date.now();
    const guard = `v.id=? AND v.updated_at=? AND c.id=? AND v.state='draft' AND c.state IN ('draft','scheduled')
      AND v.id=${campaignDraftForReview}`;
    const authorized = `${senderWriteGuard} AND EXISTS(SELECT 1 FROM ${activeProductOperators}
      WHERE n.id=? AND ${eligibleCampaignRequester})`;
    const targets = `${eligibleCampaignReviewer} AND n.id<>v.last_editor_operator_id`;
    const hasTargets = `EXISTS(SELECT 1 FROM ${activeProductOperators} WHERE ${targets})`;
    const saved = [revisionId,version,campaignId];
    const authorization = [authority.sessionId,actor,authority.version,now,actor];
    const requestingOwnSave = [savedAt??null,actor];
    const detail = JSON.stringify({campaignId,revisionId,blockedHosts:review.blockedHosts.map(({host}) => ({host}))});
    const [state, , , requestRows] = await db.batch<{enabled:number;eligible:number;authorized:number;editor:string|null;requestId:string}>([
      db.prepare(`SELECT ${approvalPolicyEnabled} AS enabled, ${hasTargets} AS eligible, (${authorized}) AS authorized,
        v.last_editor_operator_id AS editor FROM campaign_revisions v JOIN campaigns c ON c.id=v.campaign_id WHERE ${guard}`)
        .bind(...authorization,...saved),
      db.prepare(`INSERT INTO lifecycle_audit_entries
        (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'operator',?,'campaign.approval-requested','campaign-revision',?,?,?,?
        FROM campaign_revisions v JOIN campaigns c ON c.id=v.campaign_id WHERE ${guard} AND ${authorized}
          AND (NOT ${approvalPolicyEnabled} OR (?=v.updated_at AND v.last_editor_operator_id=? AND ${hasTargets}))
        ON CONFLICT(operation_key) DO NOTHING`)
        .bind(ulid(now),key,actor,revisionId,detail,now,now,...saved,...authorization,...requestingOwnSave),
      db.prepare(`INSERT INTO campaign_approval_notices (request_id,operator_id,delivery_id)
        SELECT a.id,n.id,lower(hex(randomblob(16))) FROM ${activeProductOperators}
        JOIN lifecycle_audit_entries a ON a.operation_key=?
        JOIN campaign_revisions v ON v.id=a.entity_id JOIN campaigns c ON c.id=v.campaign_id
        WHERE ${guard} AND ${approvalPolicyEnabled} AND ?=v.updated_at AND v.last_editor_operator_id=? AND ${targets} AND ${authorized}
        ON CONFLICT(request_id,operator_id) DO UPDATE SET status='pending',retry_at=0
        WHERE campaign_approval_notices.status='rejected'`).bind(key,...saved,...requestingOwnSave,...authorization),
      db.prepare('SELECT id AS requestId FROM lifecycle_audit_entries WHERE operation_key=?').bind(key),
    ]);
    const [current] = state.results;
    if (!current || (current.enabled && savedAt !== version)) return c.json({error:'stale_revision'},409);
    if (!current.authorized) return c.json({error:'authority_changed'},403);
    if (!current.enabled) return c.json({status:'approval-requested'});
    if (!current.editor) {
      return c.json({error:'editor_unknown',detail:campaignApprovalRestriction(null,actor)},409);
    }
    if (current.editor !== actor) return c.json({error:'editor_required',detail:'The operator who last saved the draft can request its approval.'},409);
    if (!current.eligible) return c.json({error:'no_eligible_reviewer'},409);

    const requestId = requestRows.results[0]?.requestId;
    if (requestId) await sendApprovalRequestMail(platform,requestId);
    const statuses = (await db.prepare(`SELECT m.status FROM campaign_approval_notices m
      JOIN lifecycle_audit_entries a ON a.id=m.request_id WHERE a.operation_key=?`).bind(key).all<{status:string}>()).results;
    return c.json({status:'approval-requested',
      emailPending:statuses.some(row => row.status==='pending'),
      emailUnconfirmed:statuses.some(row => !['accepted','pending'].includes(row.status))});
  });
  return routes;
}
