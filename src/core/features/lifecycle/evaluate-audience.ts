import { marketingFrequencyWindowMs } from './policies';
import { audienceMarketingHistory } from './audience-marketing-history';
import { parseStructuredRules, productIdsFromRules } from './rules';
import type { LifecycleRepository } from './repository';
import type { Channel, FrozenCandidate, LifecycleRuntime } from './types';

/** One eligibility calculation for saved segments, draft estimates and approval review. */
export async function evaluateAudience(runtime:LifecycleRuntime,_repository:LifecycleRepository,input:{recipientLocal?:boolean;ignoreFrequency?:boolean;campaignId?:string;messageCategory?:string;senderName?:string;dormancyPolicyJson?:string;inclusionRuleJson:string;exclusionRulesJson:string;channels:Channel[]},now:Date) {
  const parsedRules = parseStructuredRules(input.inclusionRuleJson, input.exclusionRulesJson);
  const selectedChannels = [...new Set(input.channels)];
  const preferenceCampaign = input.messageCategory && input.senderName
    ? { messageCategory: input.messageCategory, senderName: input.senderName } : undefined;
  const audience = parsedRules.ok
    ? await runtime.audience.resolveFrozenCandidates({
        campaignId: input.campaignId,
        dormancyPolicyJson:input.dormancyPolicyJson,
        preferenceCampaign,
        inclusionRule: parsedRules.inclusion,
        exclusionRules: parsedRules.exclusions,
        sourceTypes: parsedRules.sourceTypes,
        channels: selectedChannels,
        now,
      })
    : { status: 'unavailable' as const, sourceTypes: [], detail: parsedRules.detail };
  const candidates: FrozenCandidate[] = [];
  const personalisations=new Map<string,Record<string,string|null|undefined>>();
  const exclusionCounts = new Map(audience.status === 'ok'
    ? audience.exclusions.map((item) => [item.reason, item.count] as const)
    : ('observedExclusions' in audience ? audience.observedExclusions ?? [] : []).map(item=>[item.reason,item.count] as const));
  const blockingEligibility = new Set<string>();
  // People held by the frequency limit and nothing else: when the last of them is clear, and how many wait on an unknown earlier outcome.
  const frequencyHeld = {count:0,clearAt:0,unresolved:0};
  if (audience.status === 'ok' && parsedRules.ok) {
    const productIds = productIdsFromRules(parsedRules.inclusion, parsedRules.exclusions);
    const frequencyExcluded=new Set<string>();
    const matchedContactIds = audience.matchedContactIds ?? audience.candidates.map(c=>c.contactId);
    // A past week replayed now is not limited by what Mango sent since.
    const history = input.ignoreFrequency ? new Map<string, never>() : await audienceMarketingHistory(runtime.platform.database,
      [...matchedContactIds, ...audience.candidates.map(candidate=>candidate.contactId)], selectedChannels);
    for(const contactId of matchedContactIds) {
      for(const channel of selectedChannels) {
        const {lastMarketingAt, unresolvedHandoff} = history.get(`${contactId}:${channel}`) ?? {};
        if (unresolvedHandoff || (lastMarketingAt && audience.asOf.getTime() - lastMarketingAt.getTime()
          < marketingFrequencyWindowMs(channel,runtime.platform.config))) frequencyExcluded.add(contactId);
      }
    }
    if(frequencyExcluded.size) exclusionCounts.set('frequency-window',frequencyExcluded.size);
    // Bound concurrent rechecks, then consume them in the original candidate /
    // channel order so exclusions and failure precedence remain deterministic.
    for (let offset = 0; offset < audience.candidates.length; offset += 8) {
      const group = audience.candidates.slice(offset, offset + 8);
      const rechecks = await Promise.allSettled(group.flatMap(candidate => selectedChannels
        .filter(channel => candidate.channels[channel])
        .map(channel => runtime.audience.recheckHandoffEligibility({
          campaignId: input.campaignId,
          dormancyPolicyJson:input.dormancyPolicyJson,
          preferenceCampaign,
          contactId: candidate.contactId,
          channel,
          sourceTypes: parsedRules.sourceTypes,
          productIds,
          inclusionRule:parsedRules.inclusion,
          exclusionRules:parsedRules.exclusions,
          now:audience.asOf,
          ...history.get(`${candidate.contactId}:${channel}`),
          frequencyWindowMs: marketingFrequencyWindowMs(channel,runtime.platform.config),
          facts: audience.facts,
        }))));
      let recheckIndex = 0;
      for (const candidate of group) {
        const contactReasons = new Set<string>();
        const channels: FrozenCandidate['channels'] = {};
        for (const channel of selectedChannels) {
          const frozenChannel = candidate.channels[channel];
          if (!frozenChannel) continue;
          const recheck = rechecks[recheckIndex++];
          if (recheck.status === 'rejected') throw recheck.reason;
          const eligibility = recheck.value;
          if (eligibility.eligible && eligibility.contact.destination === frozenChannel.destination) {
            channels[channel] = channel === 'email' && input.recipientLocal ? {
              ...frozenChannel,
              timeZone: eligibility.contact.timeZone,
              timeZoneEvidenceAt: eligibility.contact.timeZoneEvidenceAt,
              timeZoneEvidenceSource: eligibility.contact.timeZoneEvidenceSource,
            } : frozenChannel;
            personalisations.set(`${candidate.contactId}:${channel}`,eligibility.contact.personalisation??{});
            continue;
          }
          const reason = eligibility.eligible ? 'destination-changed' : eligibility.reason;
          if(reason!=='frequency-window')contactReasons.add(reason);
          if (reason.startsWith('source-')) blockingEligibility.add(reason);
        }
        for (const reason of contactReasons) exclusionCounts.set(reason, (exclusionCounts.get(reason) ?? 0) + 1);
        if (Object.keys(channels).length) candidates.push({ ...candidate, channels });
        else if (!contactReasons.size) {
          const clear = selectedChannels.filter(channel=>candidate.channels[channel]).map(channel=>{
            const {lastMarketingAt,unresolvedHandoff}=history.get(`${candidate.contactId}:${channel}`)??{};
            return unresolvedHandoff||!lastMarketingAt?Infinity:lastMarketingAt.getTime()+marketingFrequencyWindowMs(channel,runtime.platform.config);
          });
          const clearAt=Math.min(...clear);
          if(Number.isFinite(clearAt)){frequencyHeld.count++;frequencyHeld.clearAt=Math.max(frequencyHeld.clearAt,clearAt);}
          else frequencyHeld.unresolved++;
        }
      }
    }
    // The shared reads span several statements. A store change between them
    // leaves nobody eligible, as it does for one contact at handoff.
    if (audience.facts && candidates.length && await audience.facts.changed()) {
      const reason = 'source-authority-changed';
      exclusionCounts.set(reason, (exclusionCounts.get(reason) ?? 0) + candidates.length);
      blockingEligibility.add(reason);
      candidates.length = 0;
    }
  }
  return {parsedRules,selectedChannels,audience,candidates,exclusionCounts,blockingEligibility,personalisations,frequencyHeld};
}
