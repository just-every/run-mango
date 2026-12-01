import {Hono} from 'hono';
import {z} from 'zod';
import type {createCampaignService} from '@/core/features/campaigns/service';
import type {Platform} from '@/core/shared/platform';
import {ulid} from '@/core/shared/ids';

import {currentApprovalRequest, sendApprovalRequestMail} from './approval-request-mail';
import {approvalReviewLink} from './approval-review-link';
import {activeProductOperators, approvalPolicyEnabled, campaignApprovalRestriction, eligibleCampaignReviewer} from './campaign-approval-policy';
import type {AuthVariables} from './routes';

export function approvalRequestRoutes(platform: Platform, campaigns: Pick<ReturnType<typeof createCampaignService>, 'review'>) {
  const routes = new Hono<{Variables:AuthVariables}>();
  const db = platform.database.$client;

  routes.get('/campaign-approval-requests', async c => {
    const rows = (await db.prepare(`SELECT c.id AS campaignId,v.id AS revisionId,v.updated_at AS savedAt,v.name,
      (SELECT display_name FROM operators WHERE id=a.actor_id) AS requester
      FROM campaign_approval_notices m
      ${currentApprovalRequest} AND m.operator_id=? ORDER BY a.occurred_at DESC LIMIT 20`)
      .bind(c.get('operator').id).all<{campaignId:string;revisionId:string;savedAt:number;name:string;requester:string|null}>()).results;
    return c.json({requests:rows.map(row => ({...row, href:approvalReviewLink(row.campaignId,row.revisionId,row.savedAt)}))});
  });

  routes.get('/campaigns/:id/approval-requests', async c => {
    const rows = (await db.prepare(`SELECT a.entity_id AS revisionId,a.occurred_at AS requestedAt,o.display_name AS operator,a.detail_json AS detailJson,
      CAST(substr(a.operation_key,length('approval-request:' || a.entity_id || ':')+1) AS INTEGER) AS savedAt
      FROM lifecycle_audit_entries a LEFT JOIN operators o ON o.id=a.actor_id
      JOIN campaign_revisions v ON v.id=a.entity_id WHERE v.campaign_id=? AND a.action='campaign.approval-requested'
      ORDER BY a.occurred_at DESC LIMIT 10`).bind(c.req.param('id'))
      .all<{revisionId:string;requestedAt:number;operator:string|null;detailJson:string;savedAt:number}>()).results;
    return c.json({requests:rows.map(({detailJson,...entry}) => ({...entry, blockedHosts:JSON.parse(detailJson).blockedHosts??[]}))});
  });

  routes.post('/campaigns/:id/request-approval', async c => {
    const body = z.object({revisionId:z.string().min(1),savedAt:z.number().int().nonnegative().optional()})
      .strict().safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({error:'invalid_request'},400);
    const campaignId = c.req.param('id'), actor = c.get('operator').id, {revisionId,savedAt} = body.data;
    // Resolve hosts and editor from the saved review, never from client input.
    const review = await campaigns.review(campaignId);
    const revision = review?.revision;
    if (!revision || revision.id !== revisionId || revision.state !== 'draft') return c.json({error:'revision_not_draft'},409);
    const version = revision.updatedAt.getTime();
    if (savedAt !== undefined && savedAt !== version) return c.json({error:'stale_revision'},409);
    const key = `approval-request:${revisionId}:${version}`, now = Date.now();
    const guard = `v.id=? AND v.updated_at=? AND c.id=? AND v.state='draft' AND c.state IN ('draft','scheduled')
      AND v.id=(SELECT current.id FROM campaign_revisions current WHERE current.campaign_id=c.id AND current.state='draft'
        ORDER BY (current.id=c.active_revision_id) DESC,current.version DESC LIMIT 1)`;
    const target = `${eligibleCampaignReviewer} AND n.id<>? AND n.id<>v.last_editor_operator_id`;
    const saved = [revisionId,version,campaignId], targetValues = [actor];
    const detail = JSON.stringify({campaignId,revisionId,savedAt:version,blockedHosts:review.blockedHosts.map(({host}) => ({host}))});
    const [state, , , requestRows] = await db.batch<{enabled:number;eligible:number;requestId:string}>([
      db.prepare(`SELECT ${approvalPolicyEnabled} AS enabled, EXISTS(SELECT 1 FROM ${activeProductOperators} WHERE ${target}) AS eligible
        FROM campaign_revisions v JOIN campaigns c ON c.id=v.campaign_id WHERE ${guard}`).bind(...targetValues,...saved),
      db.prepare(`INSERT INTO lifecycle_audit_entries
        (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'operator',?,'campaign.approval-requested','campaign-revision',?,?,?,?
        FROM campaign_revisions v JOIN campaigns c ON c.id=v.campaign_id WHERE ${guard}
          AND (NOT ${approvalPolicyEnabled} OR (?=v.updated_at AND EXISTS(SELECT 1 FROM ${activeProductOperators} WHERE ${target})))
        ON CONFLICT(operation_key) DO NOTHING`)
        .bind(ulid(now),key,actor,revisionId,detail,now,now,...saved,savedAt??null,...targetValues),
      db.prepare(`INSERT INTO campaign_approval_notices (request_id,operator_id,delivery_id)
        SELECT a.id,n.id,lower(hex(randomblob(16))) FROM ${activeProductOperators}
        JOIN lifecycle_audit_entries a ON a.operation_key=?
        JOIN campaign_revisions v ON v.id=a.entity_id JOIN campaigns c ON c.id=v.campaign_id
        WHERE ${guard} AND ${approvalPolicyEnabled} AND ?=v.updated_at AND ${target}
        ON CONFLICT(request_id,operator_id) DO NOTHING`).bind(key,...saved,savedAt??null,...targetValues),
      db.prepare('SELECT id AS requestId FROM lifecycle_audit_entries WHERE operation_key=?').bind(key),
    ]);
    const [current] = state.results;
    if (!current || (current.enabled && savedAt !== version)) return c.json({error:'stale_revision'},409);
    if (!current.enabled) return c.json({status:'approval-requested'});
    if (!revision.lastEditorOperatorId) {
      return c.json({error:'editor_unknown',detail:campaignApprovalRestriction(null,actor)},409);
    }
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
