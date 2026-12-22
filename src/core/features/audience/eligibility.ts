import { contactSet } from './contact-set';
import { preferenceExclusions, type PreferenceCampaign } from './preference-eligibility';
import {propertyRuleIssue} from './properties/rule-validation';
import {flattenPredicates,predicateSourceTypes,productIdsFromRules} from '@/core/features/lifecycle/rules';
import {createRuleMatcher} from './rule-matcher';
import {segmentAvailability} from './segment-availability';
import { audienceRuleFreshness, readAudienceRules, storeSourceType } from './audience-rule-sources';
import {readDormancyPolicy} from './dormancy-policy';
import {globalHoldoutReason, isContactHeldOut} from './global-holdout';
import { contactPersonalisation } from './contact-personalisation';
import {productCoverage,ruleCoverage,type CoverageStore} from './source-coverage';
import {commerceExclusions} from './commerce-exclusions';
import type { ExclusionRule, FrozenCandidate, InclusionRule } from '@/core/features/lifecycle';
import type { createStoreService } from '@/core/features/store/service';

import type { Channel } from './service';
import type { createAudienceRepository } from './repository';

const dayMs = 24 * 60 * 60 * 1000;


type AudienceRepository = ReturnType<typeof createAudienceRepository>;
type Store = Pick<ReturnType<typeof createStoreService>, 'freshness' | 'sourceActivities' | 'sourceRecords' | 'sourceActivitiesOf' | 'sourceRecordsOf'> & CoverageStore;
type Recheck = {
  campaignId?: string;
  dormancyPolicyJson?: string;
  preferenceCampaign?: PreferenceCampaign;
  sourceTypes: string[];
  productId?: string;
  productIds?: string[];
  inclusionRule?: InclusionRule;
  exclusionRules?: ExclusionRule[];
  now?: Date;
};
type Recipient = { contactId: string; channel: Channel; lastMarketingAt?: Date; unresolvedHandoff?: boolean; frequencyWindowMs?: number };

export async function selectedChannel(
  repository: AudienceRepository,
  contactId: string,
  channel: Channel,
  now: Date,
  isSuppressed: (channel: Channel, destination: string) => Promise<boolean>,
): Promise<FrozenCandidate['channels'][Channel] | undefined> {
  const contact = await repository.getContact(contactId);
  if (!contact || contact.mergeLock || (channel === 'email' ? contact.emailStatus : contact.smsStatus) !== 'subscribed') return undefined;
  const [emails, phones, evidence] = await Promise.all([
    repository.listEmails(contactId),
    repository.listPhones(contactId),
    repository.listConsent(contactId),
  ]);
  if (channel === 'email') {
    const address = emails
      .filter((entry) => entry.channelStatus === 'subscribed')
      .sort((left, right) => (right.channelStatusAt?.getTime() ?? 0) - (left.channelStatusAt?.getTime() ?? 0))[0];
    if (!address || await isSuppressed('email', address.email)) return undefined;
    const consents = evidence
      .filter((entry) => entry.channel === 'email' && entry.destination === address.email && ((entry.confirmedAt && entry.confirmedAt <= now)||(entry.incumbentAt&&entry.incumbentAt<=now)))
      .map((entry) => ({
        destination: entry.destination,
        brandOrLegalSender: entry.brandOrLegalSender,
        smsProgramme: entry.smsProgram ?? undefined,
        frequencyDisclosure: entry.frequencyDisclosure,
        category: entry.messageCategory,
        jurisdiction: entry.destinationJurisdiction,
      }));
    return consents.length ? { destination: address.email, consents } : undefined;
  }
  const phone = phones
    .filter((entry) => entry.identityStatus === 'active' && entry.channelStatus === 'subscribed')
    .sort((left, right) => (right.channelStatusAt?.getTime() ?? 0) - (left.channelStatusAt?.getTime() ?? 0))[0];
  if (!phone || await isSuppressed('sms', phone.phoneE164)) return undefined;
  const consents = evidence
    .filter((entry) => entry.channel === 'sms' && entry.destination === phone.phoneE164 && ((entry.confirmedAt && entry.confirmedAt <= now)||(entry.incumbentAt&&entry.incumbentAt<=now)))
    .map((entry) => ({
      destination: entry.destination,
      brandOrLegalSender: entry.brandOrLegalSender,
      smsProgramme: entry.smsProgram ?? undefined,
        frequencyDisclosure: entry.frequencyDisclosure,
      category: entry.messageCategory,
      jurisdiction: entry.destinationJurisdiction,
    }));
  if (!consents.length) return undefined;
  // A telephone calling code is not an ISO jurisdiction (`+61` could not be
  // passed to a sender-registration check that expects `AU`). The consent
  // evidence is the legal destination scope and is therefore the authority.
  const country = consents
    .map((consent) => consent.jurisdiction.trim().toUpperCase())
    .find((jurisdiction) => /^[A-Z]{2}$/.test(jurisdiction));
  return {
    destination: phone.phoneE164,
    country,
    timeZone: phone.timeZone ?? undefined,
    timeZoneEvidenceAt: phone.locationRecordedAt ?? undefined,
    timeZoneEvidenceSource: phone.locationSource ?? undefined,
    consents,
  };
}

export function createAudienceEligibility(audience: AudienceRepository, commerce: Store, hashDestination: (destination: string) => Promise<string>) {
  const channelReader = (repository: AudienceRepository, now: Date) => (contactId: string, channel: Channel) => selectedChannel(repository, contactId, channel, now,
    async (kind, destination) => repository.hasDestinationSuppression(await hashDestination(destination), kind));
  async function dormancy(repository:AudienceRepository,contactId:string,now:Date,policyJson?:string) {
    const policy=readDormancyPolicy(policyJson),cutoff=now.getTime()-policy.windowDays*dayMs;
    const [last,history]=await Promise.all([repository.lastQualifyingActivity(contactId,now),repository.importedHistoryWindow(contactId,now,cutoff)]);
    const dormant=(!last||last.getTime()<cutoff)&&!history.noHistory;
    const openOnly=dormant&&history.importedOpens;
    return {dormant,noHistory:history.noHistory,openOnly,excluded:policy.enabled&&dormant&&!(policy.includeOpenOnly&&openOnly)};
  }
  async function recheck(repository: AudienceRepository, store: Store, input: Recheck, recipients: Recipient[]) {
    const now = input.now ?? new Date();
    const channelOf = channelReader(repository, now);
    const matcher=createRuleMatcher(repository,store,now,channelOf,input.campaignId,input.preferenceCampaign);
    const refuseAll = (reason: string, detail: string) => recipients.map(() => ({ eligible: false as const, reason, detail }));
    const sourceGeneration=await repository.sourceGeneration();
    if(input.inclusionRule){const issue=propertyRuleIssue(await repository.segmentPropertyDefinitions(),input.inclusionRule,input.exclusionRules??[]);if(issue)return refuseAll(issue.error,issue.error+': '+issue.property);}
    if (input.inclusionRule) {
      const detail = await matcher.campaignRuleIssue(input.inclusionRule, input.exclusionRules ?? [], false);
      if (detail) return refuseAll('campaign-activity-unavailable', detail);
    }
    const products = input.productIds ?? (input.productId ? [input.productId] : []);
    const ruleSources=input.inclusionRule?[...flattenPredicates(input.inclusionRule),...(input.exclusionRules??[]).map(rule=>rule.predicate)].flatMap(predicateSourceTypes):[];
    const sourceTypes = [...new Set([...[...input.sourceTypes,...ruleSources].map(storeSourceType), ...(products.length ? ['order','refund'] as const : [])])];
    const freshnessIssues = [...await store.freshness(sourceTypes, now), ...await productCoverage(store,products,now), ...(input.inclusionRule ? [...await ruleCoverage(store,input.inclusionRule,input.exclusionRules??[],now),...await segmentAvailability(repository,input.inclusionRule,input.exclusionRules??[])] : [])];
    let held: ReturnType<AudienceRepository['activeHoldout']> | undefined;
    // An answer from the saved conditions stands only if no source changed while they were read.
    const fromConditions = new Set<Recipient>();
    const assess = async (recipient: Recipient) => {
      const { contactId, channel, lastMarketingAt, unresolvedHandoff, frequencyWindowMs } = recipient;
      const contact = await repository.getContact(contactId);
      if (!contact) return await repository.findMerge(contactId)
        ? {eligible:false as const,reason:'contact-merged',detail:'The approved contact was merged. This recipient is excluded; approval never transfers to another contact.'}
        : { eligible: false as const, reason: 'contact-erased', detail: 'The contact no longer exists.' };
      if (contact.mergeLock) return {eligible:false as const,reason:'contact-merging',detail:'The contact is being merged.'};
      const channelData = await channelOf(contact.id, channel);
      if (!channelData) return { eligible: false as const, exclusion: 'permission' as const, reason: 'channel-not-subscribed', detail: 'Only a subscribed destination with confirmed consent is eligible for marketing.' };
      const restriction = await repository.preferenceRestriction(contact.id, input.preferenceCampaign);
      const [preferenceReason] = preferenceExclusions(restriction, channel, now, lastMarketingAt);
      if (preferenceReason) return { eligible: false as const, exclusion: 'permission' as const, reason: preferenceReason, detail: 'A recipient marketing preference excludes this message.' };
      const holdout = await (held ??= repository.activeHoldout(now));
      if (holdout && await isContactHeldOut(holdout, contact.id, () => repository.mergedIntoContact(contact.id, holdout.startedAt))) {
        return { eligible: false as const, reason: globalHoldoutReason, detail: 'This contact is in the installation-wide marketing holdout.' };
      }
      if ((await dormancy(repository,contact.id,now,input.dormancyPolicyJson)).excluded) {
        return { eligible: false as const, reason: 'dormant', detail: 'No click, order, or consent change was recorded in the dormancy window.' };
      }
      if (unresolvedHandoff) {
        return { eligible: false as const, reason: 'frequency-window', detail: 'A prior marketing handoff still needs reconciliation.' };
      }
      if (frequencyWindowMs && lastMarketingAt && now.getTime() - lastMarketingAt.getTime() < frequencyWindowMs) {
        return { eligible: false as const, reason: 'frequency-window', detail: 'The channel frequency window has not elapsed.' };
      }
      const commerceReasons = commerceExclusions(products.length ? await store.sourceRecords(contact.id) : [], products, now);
      if (commerceReasons.size) return {eligible:false as const,reason:[...commerceReasons][0],detail:'Recorded product purchase, return, or refund excludes this contact.'};
      if (freshnessIssues.length) {
        return {
          eligible: false as const,
          reason: freshnessIssues[0].reason,
          detail: freshnessIssues[0].detail,
          retryAt: new Date(now.getTime() + 60_000),
        };
      }
      // Frozen candidates are an upper bound, not continuing selection authority.
      // Re-evaluate every saved condition against current facts for every step and
      // handoff. Unavailable sources above must defer, never masquerade as a miss.
      fromConditions.add(recipient);
      const included = !input.inclusionRule || await matcher.groupMatches(contact.id,input.inclusionRule,contact);
      const exclusions:string[]=[];
      for(const rule of input.exclusionRules??[])if(await matcher.predicateMatches(contact.id,rule.predicate,contact))exclusions.push(rule.reason);
      const personalisation={...await repository.propertyPersonalisation(contact.id),...contactPersonalisation(contact,channelData.destination)};
      if (!included) return {
        eligible: false as const, exclusion: 'membership' as const,
        reason: input.inclusionRule&&flattenPredicates(input.inclusionRule).some(predicate => predicate.sourceType === 'campaign' && predicate.field === 'followup') ? 'followup-not-eligible' : 'audience-no-longer-matches',
        detail: 'This person is outside the saved audience conditions.',
      };
      if (exclusions.length) return {eligible: false as const, exclusion: 'membership' as const, reason: exclusions[0], detail: 'This person now matches a saved audience exclusion.'};
      return {
        eligible: true as const,
        sourceGeneration,
        contact: {
          contactId: contact.id,
          destination: channelData.destination,
          country: channelData.country,
          timeZone: channel === 'email' ? contact.emailTimeZone ?? undefined : channelData.timeZone,
          timeZoneEvidenceAt: channel === 'email' ? contact.emailTimeZoneRecordedAt ?? undefined : channelData.timeZoneEvidenceAt,
          timeZoneEvidenceSource: channel === 'email' ? contact.emailTimeZoneSource ?? undefined : channelData.timeZoneEvidenceSource,
          personalisation,
        },
      };
    };
    const results: Awaited<ReturnType<typeof assess>>[] = [];
    for (const recipient of recipients) results.push(await assess(recipient));
    if (!fromConditions.size || sourceGeneration === await repository.sourceGeneration()) return results;
    return results.map((result, index) => fromConditions.has(recipients[index])
      ? {eligible:false as const,reason:'source-authority-changed',detail:'Store authority changed while eligibility was being checked.',retryAt:new Date(now.getTime()+60_000)} : result);
  }

  /** At handoff: every fact is read fresh for this recipient. */
  async function recheckHandoffEligibility({ contactId, channel, lastMarketingAt, unresolvedHandoff, frequencyWindowMs, ...input }: Recheck & Recipient) {
    const [result] = await recheck(audience, commerce, input, [{ contactId, channel, lastMarketingAt, unresolvedHandoff, frequencyWindowMs }]);
    return result;
  }

  /** In a review: the same rules for a whole audience, in the order given, with each fact read for thousands at a time. */
  async function recheckCandidates({ recipients, ...input }: Recheck & { recipients: Recipient[] }) {
    const { repository, store } = contactSet(audience, commerce, recipients.map(recipient => recipient.contactId));
    return recheck(repository, store, input, recipients);
  }

  async function resolveFrozenCandidates(input: {
    campaignId?: string;
    dormancyPolicyJson?: string;
    preferenceCampaign?: PreferenceCampaign;
    inclusionRule: unknown;
    exclusionRules: unknown[];
    sourceTypes: string[];
    channels: Channel[];
    now: Date;
  }) {
    const parsed = await readAudienceRules(audience, JSON.stringify(input.inclusionRule), JSON.stringify(input.exclusionRules));
    if (!parsed.ok) return { status: 'unavailable' as const, sourceTypes: [], detail: parsed.detail };
    const matcherFor = (set: { repository: AudienceRepository; store: Store }) => createRuleMatcher(set.repository, set.store, input.now,
      channelReader(set.repository, input.now), input.campaignId, input.preferenceCampaign);
    const contacts = await audience.listContacts();
    const everyone = matcherFor(contactSet(audience, commerce, contacts.map(contact => contact.id)));
    const campaignIssue = await everyone.campaignRuleIssue(parsed.inclusion, parsed.exclusions);
    if (campaignIssue) return {status:'unavailable' as const,sourceTypes:[],detail:campaignIssue};
    const products = parsed.products;
    const freshnessIssues = await audienceRuleFreshness(audience, commerce, parsed, input.now);
    const holdout = await audience.activeHoldout(input.now);
    const matched: typeof contacts = [];
    for (const contact of contacts) if (await everyone.groupMatches(contact.id, parsed.inclusion, contact)) matched.push(contact);
    // Only the people the rules select need the remaining facts.
    const matchedContactIds = matched.map(contact => contact.id);
    const { repository, store } = contactSet(audience, commerce, matchedContactIds);
    const channelOf = channelReader(repository, input.now), matcher = matcherFor({ repository, store });
    const counts = new Map<string, number>();
    const candidates: FrozenCandidate[] = [];
    let openOnlyCount=0;
    const noHistoryContactIds:string[]=[],dormancyIncludedContactIds:string[]=[];
    for (const contact of matched) {
      const reasons = new Set<string>();
      for(const rule of parsed.exclusions)if(await matcher.predicateMatches(contact.id,rule.predicate,contact))reasons.add(rule.reason);
      const inactivity=await dormancy(repository,contact.id,input.now,input.dormancyPolicyJson);
      if(inactivity.excluded){reasons.add('dormant');if(inactivity.openOnly)openOnlyCount++;}
      for (const reason of commerceExclusions(products.length ? await store.sourceRecords(contact.id) : [], products, input.now)) reasons.add(reason);
      if (contact.mergeLock) reasons.add('contact-merging');
      const channels = Object.fromEntries((await Promise.all(input.channels.map(async (channel) => [channel, await channelOf(contact.id, channel)] as const)))
        .filter((entry): entry is [Channel, NonNullable<FrozenCandidate['channels'][Channel]>] => Boolean(entry[1])));
      // Report every observed exclusion, including consent when another rule or
      // dormancy also excludes this contact. Reason counts may overlap.
      for(const channel of input.channels) if(!channels[channel]) {
        const status=channel==='email'?contact.emailStatus:contact.smsStatus;
        const reason=status==='subscribed'?`${channel}-consent-or-suppression`:`${channel}-${status}`;
        counts.set(reason,(counts.get(reason)??0)+1);
      }
      if (Object.keys(channels).length && holdout && await isContactHeldOut(holdout, contact.id, () => repository.mergedIntoContact(contact.id, holdout.startedAt))) reasons.add(globalHoldoutReason);
      const restriction = await repository.preferenceRestriction(contact.id, input.preferenceCampaign);
      const preferenceReasons = new Set<string>();
      for (const channel of input.channels) {
        if (!channels[channel]) continue;
        const excluded = preferenceExclusions(restriction, channel, input.now);
        for (const reason of excluded) preferenceReasons.add(reason);
        if (excluded.length) delete channels[channel];
      }
      for (const reason of new Set([...reasons, ...preferenceReasons])) counts.set(reason, (counts.get(reason) ?? 0) + 1);
      if(reasons.size || !Object.keys(channels).length) continue;
      if(inactivity.noHistory)noHistoryContactIds.push(contact.id);
      if(inactivity.dormant)dormancyIncludedContactIds.push(contact.id);
      candidates.push({ contactId: contact.id, contactIdentityKey: contact.id, channels });
    }
    if (freshnessIssues.length) {
      const unavailable = freshnessIssues.filter((issue) => issue.reason === 'source-unavailable').map((issue) => issue.sourceType);
      return {
        observedExclusions: [...counts.entries()].map(([reason,count])=>({reason,count})),
        status: unavailable.length ? 'unavailable' as const : 'stale' as const,
        sourceTypes: [...new Set(freshnessIssues.map((issue) => issue.sourceType))],
        sourceIssues: freshnessIssues.map(({sourceType, reason}) => ({sourceType, reason})),
        detail: freshnessIssues.map((issue) => issue.detail).join(' '),
      };
    }
    return {
      status: 'ok' as const,
      noHistoryContactIds,dormancyIncludedContactIds,openOnlyCount,
      candidateCount: matched.length,
      matchedContactIds,
      asOf: input.now,
      candidates,
      exclusions: [...counts.entries()].map(([reason, count]) => ({ reason, count })),
    };
  }

  return { recheckHandoffEligibility, recheckCandidates, resolveFrozenCandidates };
}
