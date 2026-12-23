import {liveCatalogValues,CatalogBlocked} from '@/core/features/campaigns/catalog-values';
import {relayAddsFooter,withoutFooter} from '@/core/features/company-mail/content';
import {catalogBlocks,type CatalogRenderings} from '@/core/features/campaigns/catalog-blocks';
import {CatalogDeliverySkip} from '@/core/features/campaigns/catalog-outcomes';
import {inspectRevisionLinks} from './link-checks';
import {messageDestinationInspector} from '@/core/features/campaigns/destination-inspection';
import {analyticsContext} from '@/core/features/settings/analytics-policy';
import {appendOpenPixel} from '@/core/features/insights/open-tracking';
import { managedSmsText } from '@/core/features/sms/content';
import { smsProgrammeSchema } from '@/core/features/sms/policy';
import {renderTracking} from './message-tracking';
import { renderMessageContent, invalidMessagePersonalisation } from '@/core/features/campaigns/message-content';
import { inspectEmailHtml } from '@/core/features/campaigns/email-html-policy';
import { sponsorLink } from '@/core/features/campaigns/sponsorships';
import { demoLinkOrigin } from '@/core/features/bootstrap/demo-links';
import { preferencePath } from '@/core/features/audience/preference-path';
import { confirmationUnsubscribePath, oneClickUnsubscribePath } from '@/core/features/audience/unsubscribe-paths';
import type { DeliveryRequest, EligibilityResult, LifecycleRuntime } from './types';
import type { LifecycleRepository } from './repository';

type DeliveryEnvelope = NonNullable<Awaited<ReturnType<LifecycleRepository['getDeliveryEnvelope']>>>;
type EligibleContact = Extract<EligibilityResult, { eligible: true }>;

export function serializeDeliveryRequest(request: DeliveryRequest) {
  return JSON.stringify({ ...request, handoffStartedAt: request.handoffStartedAt.toISOString() });
}

export function parseDeliveryRequest(value: string): DeliveryRequest {
  const parsed = JSON.parse(value) as Omit<DeliveryRequest, 'handoffStartedAt'> & { handoffStartedAt: string };
  return { ...parsed, handoffStartedAt: new Date(parsed.handoffStartedAt) };
}

export async function prepareDeliveryRequest(
  runtime: LifecycleRuntime,
  envelope: DeliveryEnvelope,
  eligibility: EligibleContact,
  now: Date,
) {
  const relayFooter = envelope.recipient.channel === 'email' && relayAddsFooter(runtime.platform.config);
  // Mail prepared for another provider carries, or lacks, the footer this one needs. It never left, so prepare it again.
  // So does relay mail an older Mango prepared without the one-click link that marks it as a newsletter.
  const saved = envelope.recipient.outboundRequestJson ? parseDeliveryRequest(envelope.recipient.outboundRequestJson) : undefined;
  const usable = !saved || ((saved.footer === 'relay') === relayFooter && (!relayFooter || Boolean(saved.content.headers?.['List-Unsubscribe'])));
  if (envelope.recipient.outboundRequestJson && usable && (!envelope.recipient.outboundRequestJson.includes('\"catalog\":') || envelope.recipient.attemptCount>0)) {
    const request=parseDeliveryRequest(envelope.recipient.outboundRequestJson);
    // Keep the provider's idempotent request byte-for-byte stable. Revocation is
    // enforced when an existing pixel is fetched, without changing saved mail.
    return { request, trackedLinks: [], requestJson: envelope.recipient.outboundRequestJson };
  }
  let catalog:CatalogRenderings|undefined;
  const revision=relayFooter?{...envelope.revision,...withoutFooter(envelope.revision)}:envelope.recipient.channel==='email'?envelope.revision:{...envelope.revision,emailBody:'',emailText:''};
  const demoOrigin=demoLinkOrigin(runtime.platform.config);
  const blocks=catalogBlocks(revision.emailBody);
  if(blocks.length){
    const inspect=await messageDestinationInspector(runtime.platform);
    try{catalog=await liveCatalogValues(runtime.platform,revision.emailBody,now,inspect);}catch(error){throw new CatalogDeliverySkip(error instanceof CatalogBlocked?'catalog-blocked':'catalog-unavailable');}
    if(Object.values(catalog).some(value=>value.skip))throw new CatalogDeliverySkip('catalog-empty',blocks.flatMap(({key})=>catalog![key].hidden));
    if((await inspectRevisionLinks({revision,links:[]},runtime.platform,{inspect,catalog})).some(row=>!row.inspection.ok))throw new CatalogDeliverySkip('catalog-blocked');
  }
  const htmlPolicy = inspectEmailHtml(revision.emailBody, undefined, demoOrigin);
  const invalidTokens = invalidMessagePersonalisation(revision);
  if (invalidTokens.length || (envelope.recipient.channel === 'email' && htmlPolicy.issues.length)) {
    throw new Error(`Saved content is outside the allowed authoring set: ${[...htmlPolicy.issues, ...invalidTokens].join(' ')}`);
  }
  const publicBaseUrl = runtime.platform.config.publicBaseUrl.toString().replace(/\/$/, '');
  const expiresAt = new Date(now.getTime() + 365 * 86_400_000);
  const unsubscribe = await runtime.audience.issueMarketingUnsubscribe({
    contactId: envelope.recipient.contactId,
    channel: envelope.recipient.channel,
    recipientStepId: envelope.recipient.id,
    expiresAt,
  });
  const catalogDestinations = new Set(Object.values(catalog ?? {}).flatMap(value => value.items.map(item => item.url)));
  const tracking = {analytics:analyticsContext(envelope.revision),channel:envelope.recipient.channel,enabled:envelope.revision.trackingEnabled,smsBody:envelope.revision.smsBody,sendByAt:envelope.recipient.sendByAt};
  const {trackedLinks,rewritten}=await renderTracking(runtime.platform,{...tracking,links:[...envelope.links,...Array.from(catalogDestinations,destinationUrl=>({destinationUrl}))]});
  // Only a catalog placement sharing the sponsor URL needs a second token.
  const sponsorDestination = catalogDestinations.size && tracking.enabled && tracking.channel === 'email' && envelope.sponsorshipId
    ? sponsorLink(envelope.revision.emailBody, envelope.sponsorshipId) : undefined;
  const catalogTracking = sponsorDestination && catalogDestinations.has(sponsorDestination)
    ? await renderTracking(runtime.platform, {...tracking, links: [{destinationUrl:sponsorDestination}]})
    : undefined;
  const unsubscribeUrl = `${publicBaseUrl}${confirmationUnsubscribePath(unsubscribe.token)}`;
  const oneClickUrl = `${publicBaseUrl}${oneClickUnsubscribePath(unsubscribe.token)}`;
  const preferenceUrl = envelope.recipient.channel === 'email' && !relayFooter && envelope.revision.preferenceLinkEnabled ? publicBaseUrl + preferencePath(await runtime.audience.issuePreferenceLink({
    contactId: envelope.recipient.contactId, recipientStepId: envelope.recipient.id, expiresAt,
  }, now)) : undefined;
  const rendered = renderMessageContent(revision, {catalog,analytics:tracking.analytics, values: eligibility.contact.personalisation, unsubscribeUrl, preferenceUrl, rewrittenLinks: rewritten, catalogRewrites: catalogTracking?.rewritten});
  const smsApproval=envelope.recipient.channel==='sms'?await runtime.platform.database.$client.prepare('SELECT policy_digest,sender,policy_json FROM sms_approval_policies WHERE revision_id=?').bind(envelope.recipient.revisionId).first<{policy_digest:string;sender:string;policy_json:string}>():undefined;
  if(envelope.recipient.channel==='sms'&&!smsApproval)throw new Error('SMS approval lacks its frozen programme policy; review the revision again.');
  const smsPolicy=smsApproval?smsProgrammeSchema.parse(JSON.parse(smsApproval.policy_json).policy):undefined;
  const content: DeliveryRequest['content'] = envelope.recipient.channel === 'email'
    ? {
        subject: rendered.subject, preheader: rendered.preheader, html: await appendOpenPixel(runtime.platform,envelope.recipient.id,rendered.html,new Date(now.getTime()+30*86400000)), text: rendered.text,
        from: {name: envelope.revision.senderName, email: envelope.revision.fromEmail}, replyTo: envelope.revision.replyToEmail,
        headers: {'List-Unsubscribe': `<${oneClickUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'},
      }
    : {text: managedSmsText(rendered.sms,smsPolicy!,smsApproval!.sender)};
  const request: DeliveryRequest = {
    purpose:'marketing',
    ...(relayFooter?{footer:'relay' as const}:{}),
    ...(catalog?{catalog:{readAt:Object.values(catalog)[0].readAt,hidden:blocks.flatMap(row=>catalog![row.key].hidden),emptyBlocks:blocks.filter(row=>catalog![row.key].items.length===0).length}}:{}),
    ...(smsApproval?{smsAuthority:{policyDigest:smsApproval.policy_digest,expiresAt:envelope.recipient.sendByAt.getTime()}}:{}),
    recipientStepId: envelope.recipient.id,
    idempotencyKey: envelope.recipient.idempotencyKey,
    to: eligibility.contact.destination,
    sender: envelope.recipient.channel === 'email'
      ? `${envelope.revision.senderName} <${envelope.revision.fromEmail}>`
      : envelope.revision.smsSender,
    content,
    callbackUrl: `${publicBaseUrl}/webhooks/${envelope.recipient.channel === 'email' ? 'mail' : 'sms'}/status`,
    handoffStartedAt: now,
  };
  return { request, requestJson: serializeDeliveryRequest(request), trackedLinks: [
    ...trackedLinks,
    ...catalogTracking?.trackedLinks.map(link => ({...link, catalogOnly:true})) ?? [],
  ] };
}
