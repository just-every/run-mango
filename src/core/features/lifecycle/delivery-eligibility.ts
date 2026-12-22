import {marketingFrequencyWindowMs} from './policies';
import {parseStructuredRules,productIdsFromRules} from './rules';
import type {LifecycleRepository} from './repository';
import type {LifecycleRuntime} from './types';

/** The same current source, consent and frequency view drives dispatch and ETA. */
export function recheckDeliveryEligibility(runtime:LifecycleRuntime,repository:LifecycleRepository,envelope:NonNullable<Awaited<ReturnType<LifecycleRepository['getDeliveryEnvelope']>>>,now:Date,exceptRecipientStepId?:string) {
  const rules=parseStructuredRules(envelope.inclusionRuleJson,envelope.exclusionRulesJson);
  return repository.readMarketingHistory(envelope.recipient.contactId,envelope.recipient.channel,exceptRecipientStepId).then(history=>runtime.audience.recheckHandoffEligibility({
    campaignId: envelope.recipient.campaignId,
    dormancyPolicyJson:envelope.dormancyPolicyJson,
    preferenceCampaign:envelope.revision,
    contactId:envelope.recipient.contactId,channel:envelope.recipient.channel,sourceTypes:envelope.sourceTypes,
    productIds:rules.ok?productIdsFromRules(rules.inclusion,rules.exclusions):undefined,
    inclusionRule:rules.ok?rules.inclusion:undefined,exclusionRules:rules.ok?rules.exclusions:undefined,
    now,...history,frequencyWindowMs:marketingFrequencyWindowMs(envelope.recipient.channel,runtime.platform.config),
  }));
}
