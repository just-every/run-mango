import {escapeHtml} from '@/core/features/campaigns/email-html-policy';
import {createBaseMailSender} from '@/core/platform/adapters/base-mail';
import {ProviderDeferredError} from '@/core/shared/provider-deferred-error';
import type {Platform} from '@/core/shared/platform';

import {approvalReviewLink} from './approval-review-link';
import {activeProductOperators, approvalPolicyEnabled, eligibleCampaignReviewer} from './campaign-approval-policy';

export const currentApprovalRequest = `JOIN lifecycle_audit_entries a ON a.id=m.request_id
  JOIN campaign_revisions v ON v.id=a.entity_id
  JOIN campaigns c ON c.id=v.campaign_id
  WHERE a.action='campaign.approval-requested' AND ${approvalPolicyEnabled}
    AND v.state='draft' AND c.state IN ('draft','scheduled')
    AND a.operation_key='approval-request:' || v.id || ':' || v.updated_at
    AND v.id=(SELECT current.id FROM campaign_revisions current
      WHERE current.campaign_id=c.id AND current.state='draft'
      ORDER BY (current.id=c.active_revision_id) DESC,current.version DESC LIMIT 1)`;

export async function sendApprovalRequestMail(platform: Platform, requestId?: string) {
  const {config, database} = platform;
  const db = database.$client;
  const notices = (await db.prepare(`SELECT m.delivery_id AS id FROM campaign_approval_notices m
    ${currentApprovalRequest} AND m.status='pending' AND m.retry_at<=? AND (? IS NULL OR m.request_id=?)
    ORDER BY m.retry_at,m.delivery_id LIMIT 20`).bind(Date.now(),requestId??null,requestId??null).all<{id:string}>()).results;
  if (!notices.length) return;

  for (const {id} of notices) {
    // Record the handoff before contacting the provider. Retry only known
    // deferrals; a worker restart or uncertain receipt never sends it twice.
    const notice = await db.prepare(`UPDATE campaign_approval_notices SET status='handoff-unknown'
      WHERE delivery_id=? AND status='pending' AND retry_at<=? AND EXISTS (
        SELECT 1 FROM campaign_approval_notices m ${currentApprovalRequest} AND m.delivery_id=?
        AND EXISTS(SELECT 1 FROM ${activeProductOperators} WHERE n.id=m.operator_id AND ${eligibleCampaignReviewer})
      )
      RETURNING
        (SELECT n.email FROM oa_operators n WHERE n.id=operator_id) AS email,
        (SELECT v.campaign_id FROM lifecycle_audit_entries a JOIN campaign_revisions v ON v.id=a.entity_id WHERE a.id=request_id) AS campaignId,
        (SELECT a.entity_id FROM lifecycle_audit_entries a WHERE a.id=request_id) AS revisionId,
        (SELECT v.updated_at FROM lifecycle_audit_entries a JOIN campaign_revisions v ON v.id=a.entity_id WHERE a.id=request_id) AS savedAt`)
      .bind(id,Date.now(),id).first<{email:string;campaignId:string;revisionId:string;savedAt:number}>();
    if (!notice) continue;
    const url = new URL(approvalReviewLink(notice.campaignId, notice.revisionId, notice.savedAt), config.publicBaseUrl).href;
    try {
      if (config.local || config.demo) {
        await db.prepare("UPDATE campaign_approval_notices SET status='rejected' WHERE delivery_id=?").bind(id).run();
        continue;
      }
      const receipt = await createBaseMailSender(config,database).send({
        deliveryId:id, from:config.mailAuthFrom, to:[notice.email], subject:'Campaign approval requested',
        text:`A Mango campaign is ready for your review. Open the saved revision: ${url}`,
        html:`<p>A Mango campaign is ready for your review. <a href="${escapeHtml(url)}">Open the saved revision</a>.</p>`, headers:{},
      });
      if (receipt.status === 'rate_limited') {
        await db.prepare("UPDATE campaign_approval_notices SET status='pending',retry_at=? WHERE delivery_id=?")
          .bind(Date.now()+60_000,id).run();
      } else {
        await db.prepare('UPDATE campaign_approval_notices SET status=? WHERE delivery_id=?')
          .bind(receipt.status,id).run();
      }
    } catch (error) {
      if (error instanceof ProviderDeferredError) {
        await db.prepare("UPDATE campaign_approval_notices SET status='pending',retry_at=? WHERE delivery_id=?")
          .bind(error.retryAt.getTime(),id).run();
      }
    }
  }
}
