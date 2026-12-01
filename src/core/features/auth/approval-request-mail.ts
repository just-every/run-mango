import {escapeHtml} from '@/core/features/campaigns/email-html-policy';
import {cancelHandoffCost, prepareHandoffCost, settleHandoffCost, settleHandoffFailure} from '@/core/features/insights/cost-handoff';
import {configuredFrom} from '@/core/features/sender-verification/identity';
import {senderIdentitySchema} from '@/core/features/settings/sender-validation';
import {ProviderDeferredError} from '@/core/shared/provider-deferred-error';
import {ProviderTransportError, type DeliveryRequest, type Platform} from '@/core/shared/platform';

import {approvalReviewLink} from './approval-review-link';
import {activeProductOperators, approvalPolicyEnabled, campaignDraftForReview, eligibleCampaignReviewer} from './campaign-approval-policy';

export const currentApprovalRequest = `JOIN lifecycle_audit_entries a ON a.id=m.request_id
  JOIN campaign_revisions v ON v.id=a.entity_id
  JOIN campaigns c ON c.id=v.campaign_id
  WHERE a.action='campaign.approval-requested' AND ${approvalPolicyEnabled}
    AND v.state='draft' AND c.state IN ('draft','scheduled')
    AND a.operation_key='approval-request:' || v.id || ':' || v.updated_at
    AND v.id=${campaignDraftForReview}`;
export const eligibleNoticeRecipient = `EXISTS(SELECT 1 FROM ${activeProductOperators}
  WHERE n.id=m.operator_id AND n.id<>v.last_editor_operator_id AND ${eligibleCampaignReviewer})`;

export async function sendApprovalRequestMail(platform: Platform, requestId?: string) {
  const {config, database, mailer} = platform;
  const db = database.$client;
  const notices = (await db.prepare(`SELECT m.delivery_id AS id FROM campaign_approval_notices m
    ${currentApprovalRequest} AND ${eligibleNoticeRecipient} AND m.status='pending' AND m.retry_at<=? AND (? IS NULL OR m.request_id=?)
    ORDER BY m.retry_at,m.delivery_id LIMIT 20`).bind(Date.now(),requestId??null,requestId??null).all<{id:string}>()).results;
  if (!notices.length) return;
  // The Managed relay is reserved for sign-in and subscription confirmations.
  const hasSender = senderIdentitySchema.safeParse(config.mailSender).success;
  const capabilities = config.local || config.demo || config.mailOff || !hasSender ? undefined : await mailer.capabilities();
  const provider = capabilities?.provider;

  for (const {id} of notices) {
    // Record the handoff before contacting the provider. Retry only known
    // deferrals; a worker restart or uncertain receipt never sends it twice.
    const notice = await db.prepare(`UPDATE campaign_approval_notices SET status='handoff-unknown'
      WHERE delivery_id=? AND status='pending' AND retry_at<=? AND EXISTS (
        SELECT 1 FROM campaign_approval_notices m ${currentApprovalRequest} AND m.delivery_id=?
        AND ${eligibleNoticeRecipient}
      )
      RETURNING
        (SELECT n.email FROM oa_operators n WHERE n.id=operator_id) AS email,
        (SELECT v.campaign_id FROM lifecycle_audit_entries a JOIN campaign_revisions v ON v.id=a.entity_id WHERE a.id=request_id) AS campaignId,
        (SELECT a.entity_id FROM lifecycle_audit_entries a WHERE a.id=request_id) AS revisionId,
        (SELECT v.updated_at FROM lifecycle_audit_entries a JOIN campaign_revisions v ON v.id=a.entity_id WHERE a.id=request_id) AS savedAt`)
      .bind(id,Date.now(),id).first<{email:string;campaignId:string;revisionId:string;savedAt:number}>();
    if (!notice) continue;
    const finish = (status: string, retryAt = 0) => db.prepare('UPDATE campaign_approval_notices SET status=?,retry_at=? WHERE delivery_id=?')
      .bind(status,retryAt,id).run();
    if (!capabilities?.configured || (provider !== 'sendgrid' && provider !== 'resend')) {
      await finish('rejected');
      continue;
    }
    const url = new URL(approvalReviewLink(notice.campaignId, notice.revisionId, notice.savedAt), config.publicBaseUrl);
    const key = `campaign-approval-notice:${id}`;
    const request: DeliveryRequest = {
      recipientStepId:key, idempotencyKey:key, handoffStartedAt:new Date(), to:notice.email,
      sender:configuredFrom(config), callbackUrl:url.origin,
      content:{
        subject:'Campaign approval requested',
        text:`A Mango campaign is ready for your review. Open the saved revision: ${url.href}`,
        html:`<p>A Mango campaign is ready for your review. <a href="${escapeHtml(url.href)}">Open the saved revision</a>.</p>`,
      },
    };
    const cost = {key,provider,operation:'provider-handoff' as const};
    await prepareHandoffCost(database,mailer,request,cost);
    try {
      const receipt = await mailer.send(request);
      await finish(receipt.disposition);
      await settleHandoffCost(database,mailer,request,cost,receipt).catch(() => {});
    } catch (error) {
      if (error instanceof ProviderDeferredError) {
        await cancelHandoffCost(database,key).catch(() => {});
        await finish('pending',error.retryAt.getTime());
      } else {
        await settleHandoffFailure(database,mailer,request,cost,error).catch(() => {});
        if (error instanceof ProviderTransportError) {
          if (error.failure.permanent) await finish('rejected');
          else await finish('pending',Date.now()+Math.max(1,error.failure.retryAfterSeconds??60)*1000);
        }
      }
    }
  }
}
