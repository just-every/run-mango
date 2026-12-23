import type {CampaignAttribution} from '../campaign-attribution';
import {useDateFormatter} from '@/core/app/client/lib/use-date-formatter';

export function CampaignAttributionSummary({attribution,version}:{attribution?:CampaignAttribution;version:number}) {
  const formatDate=useDateFormatter();
  if(!attribution?.campaignAuthor&&!attribution?.preparedBy&&!attribution?.revisionApprover&&!attribution?.scheduledBy)return null;
  const prepared=attribution.preparedBy;
  return <section className="notice-note" aria-label="Campaign attribution">
    {prepared?<p>Drafted by {prepared.agentName}, a company agent, for {prepared.forName??'the owner'} on {formatDate(new Date(prepared.occurredAt).toISOString())}.</p>
      :attribution.campaignAuthor?<p>Campaign created by {attribution.campaignAuthor.operatorName??attribution.campaignAuthor.operatorId} on {formatDate(new Date(attribution.campaignAuthor.occurredAt).toISOString())}.</p>:null}
    {attribution.revisionApprover?<p>Revision {version} approved by {attribution.revisionApprover.operatorName??attribution.revisionApprover.operatorId} on {formatDate(new Date(attribution.revisionApprover.occurredAt).toISOString())}.</p>:null}
    {attribution.scheduledBy?<p>Revision {version} {attribution.scheduledBy.approvedBy?`approved by ${attribution.scheduledBy.approvedBy} and `:''}scheduled by {attribution.scheduledBy.agentName}, a company agent, for {attribution.scheduledBy.forName??'the owner'}{attribution.scheduledBy.approvedBy?'':' under company policy'} on {formatDate(new Date(attribution.scheduledBy.occurredAt).toISOString())}.</p>:null}
  </section>;
}
