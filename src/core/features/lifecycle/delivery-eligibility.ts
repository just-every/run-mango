import {marketingFrequencyWindowMs} from './policies';
import {parseStructuredRules,productIdsFromRules} from './rules';
import type {LifecycleRepository} from './repository';
import type {LifecycleRuntime} from './types';
import {customerEligibility} from '../flows/customer-scheduler';

/** The same current source, consent and frequency view drives dispatch and ETA. */
export async function recheckDeliveryEligibility(runtime:LifecycleRuntime,repository:LifecycleRepository,envelope:NonNullable<Awaited<ReturnType<LifecycleRepository['getDeliveryEnvelope']>>>,now:Date) {
  // Every handoff check starts from the restrictions the previous provider holds now, read as changes since the last clean read.
  await runtime.synchronizeIncumbent?.(true);
  if (envelope.subscriptionEnded) return { eligible: false as const, exclusion: 'permission' as const, retryAt: undefined,
    reason: 'channel-not-subscribed', detail: 'The reader left after approval. A new signup starts with the next newsletter.' };
  // A customer flow has the owner's reason instead of a newsletter audience.
  const customer=await customerEligibility(runtime.platform,repository,envelope,now);
  if(customer)return customer;
  const rules=parseStructuredRules(envelope.inclusionRuleJson,envelope.exclusionRulesJson);
  const history=await repository.readMarketingHistory(envelope.recipient.contactId,envelope.recipient.channel);
  const frequencyWindowMs=marketingFrequencyWindowMs(envelope.recipient.channel,runtime.platform.config);
  const answer=await runtime.audience.recheckHandoffEligibility({
    campaignId: envelope.recipient.campaignId,
    dormancyPolicyJson:envelope.dormancyPolicyJson,
    preferenceCampaign:envelope.revision,
    contactId:envelope.recipient.contactId,channel:envelope.recipient.channel,sourceTypes:envelope.sourceTypes,
    productIds:rules.ok?productIdsFromRules(rules.inclusion,rules.exclusions):undefined,
    inclusionRule:rules.ok?rules.inclusion:undefined,exclusionRules:rules.ok?rules.exclusions:undefined,
    now,...history,frequencyWindowMs,
  });
  // A newsletter issue in between only delays the rest of a welcome the reader already started.
  if(answer.eligible||answer.reason!=='frequency-window'||!history.lastMarketingAt)return answer;
  const started=await runtime.platform.database.$client.prepare('SELECT 1 FROM welcome_nodes WHERE revision_id=? AND position>1')
    .bind(envelope.recipient.revisionId).first();
  return started?{...answer,retryAt:new Date(history.lastMarketingAt.getTime()+frequencyWindowMs)}:answer;
}
