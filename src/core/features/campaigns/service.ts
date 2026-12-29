import { untimedZone } from '@/core/features/settings/newsletter-zone';
import type { CampaignFilters } from './result-model';
import { summarizeAudienceRules, withDerivedAudience } from './audience-summary';
import { parseStructuredRules } from '@/core/features/lifecycle/rules';
import type { createStoreService } from '@/core/features/store/service';

import type { createCampaignCompositionRepository, DraftSave } from './composition-repository';
import type { DraftComposition } from './draft-composition';
import type { createCampaignRepository } from './repository';
import { proposalReviewSnapshot } from './review-snapshot';
import { uncheckedAudience } from './approval-finding-words';
import { authoringSourceCheck, authoringSourceStatus } from './authoring-source-status';
import { persistedProposalClaims, projectExclusionClaims, unavailableProposalClaims } from './persisted-proposal-claims';
import type { LateLetter } from '@/core/features/lifecycle/late-copies';
import type { LinkCheckInput, blockedLinkHosts } from '@/core/features/lifecycle/link-checks';
import type { CalendarMove } from './edit-schedule';
import type { CalendarView } from './calendar';
import type { SponsorshipBooking } from './sponsorships';

export function createCampaignService(
  repository: ReturnType<typeof createCampaignRepository>,
  compositionRepository: ReturnType<typeof createCampaignCompositionRepository>,
  store: ReturnType<typeof createStoreService>,
  options: { lateLetters?:()=>Promise<LateLetter[]>; catalogSummary?:(campaignId:string)=>Promise<import('./catalog-outcomes').CatalogSummary>; smsEnabled: boolean; commerceEnabled?: boolean; aiEnabled?: boolean; marketingConnectionRequired?: boolean; now?: () => Date; blockedHosts?:(input:LinkCheckInput)=>Promise<ReturnType<typeof blockedLinkHosts>>; smsPreview?:(campaignId:string,revisionId:string)=>Promise<import('@/core/features/sms/review-preview').SmsReviewPreview|undefined> } = { smsEnabled: false },
) {
  async function campaignDetail(id: string, preferEditable = false) {
    const [campaignRead, editableRead, zoneRead] = await Promise.allSettled([
      repository.getCampaign(id), preferEditable ? compositionRepository.editable(id, true) : undefined, repository.newsletterZone(),
    ]);
    if (campaignRead.status === 'rejected') throw campaignRead.reason;
    const campaign = campaignRead.value;
    if (!campaign) return undefined;
    if (editableRead.status === 'rejected') throw editableRead.reason;
    if (zoneRead.status === 'rejected') throw zoneRead.reason;
    const editable = editableRead.value;
    const composition = editable ?? (campaign.activeRevisionId
      ? await compositionRepository.read(campaign.activeRevisionId, preferEditable)
      : undefined);
    if (!composition) {
      return {
        campaign,
        revision: undefined,
        steps: [],
        links: [],
        audience: undefined,
        audienceChannelCounts: [],
        audienceState: 'needs_recomputation' as const,
        checks: [],
      };
    }

    const rules=parseStructuredRules(composition.revision.inclusionRuleJson,composition.revision.exclusionRulesJson);
    const [late, savedChecks, scheduler, results, uncertainDeliveries, attribution, flow] = await Promise.all([
      ['scheduled','dispatching','paused'].includes(campaign.state) ? options.lateLetters?.() : undefined,
      repository.listChecks(composition.revision.id),
      repository.scheduler(options.now?.() ?? new Date()),
      !editable && ['approved','erasure-invalidated'].includes(composition.revision.state)
        ? repository.results(id, composition.revision.id, campaign.state, options.now?.() ?? new Date()) : undefined,
      repository.uncertainDeliveries(id),
      repository.attribution(id,composition.revision.id),
      repository.flow(composition.revision.id),
    ]);
    // Older drafts counted an empty set of channels. Keep every blocker,
    // but don't present that check's zeroes as evidence about the readers.
    const unmeasured = composition.revision.state === 'draft' && !flow && !composition.steps.length && !composition.audience;
    const checks = savedChecks.flatMap(check => {
      if (unmeasured && check.status === 'passed' && !check.blocking &&
          ['audience.resolution', 'audience.exclusions', 'audience.recheck'].includes(check.kind)) return [];
      if (unmeasured && check.kind === 'audience.eligible') return [{...check, detail: uncheckedAudience}];
      if (check.kind === 'audience.structured-rule') return [{...check,
        detail: summarizeAudienceRules(composition.revision.inclusionRuleJson, composition.revision.exclusionRulesJson, flow)}];
      return [authoringSourceCheck(check, rules.ok ? rules.sourceTypes : [])];
    });
    return { campaign, ...composition, catalogSummary:composition.revision.emailBody.includes('data-mango-catalog')?await options.catalogSummary?.(id):undefined,
      scheduler,
      revision: {...composition.revision, stepSettings:composition.revision.stepSettings.map(step => ({...step, timezone:untimedZone(zoneRead.value, step.timezone)})), audienceRule:summarizeAudienceRules(composition.revision.inclusionRuleJson,composition.revision.exclusionRulesJson,flow), flow},
      results, uncertainDeliveries, checks, attribution, late: late?.filter(letter => letter.campaignId === id) ?? [] };
  }

  async function proposalEntry(proposal:NonNullable<Awaited<ReturnType<typeof repository.getProposal>>>) {
    const [exclusions, steps, audience, evidence, composition] = await Promise.all([
      repository.listProposalExclusions(proposal.id), repository.listProposalSteps(proposal.id), repository.proposalAudience(proposal.id),repository.proposalEvidence(proposal.id),
      proposal.campaignId ? campaignDetail(proposal.campaignId) : undefined,
    ]);
    const context=persistedProposalClaims(proposal,steps.length,evidence.evidenceItems);
    const rules=parseStructuredRules(proposal.inclusionRuleJson,proposal.exclusionRulesJson);
    const exclusionRulesJson=projectExclusionClaims(proposal.exclusionRulesJson,evidence.evidenceItems);
    const projectedRules=parseStructuredRules(proposal.inclusionRuleJson,exclusionRulesJson);
    const labels=new Map(rules.ok&&projectedRules.ok?rules.exclusions.map((rule,index)=>[rule.reason,projectedRules.exclusions[index].reason]):[]);
    const {decisionContextJson:_,...displayProposal}=proposal;
    return {proposal:withDerivedAudience({...displayProposal,summary:context?proposal.summary:'',evidence:'',exclusionRulesJson}),
      claimsUnavailable:context?undefined:unavailableProposalClaims,
      exclusions:exclusions.map(exclusion=>({...exclusion,reason:labels.get(exclusion.reason)??exclusion.reason})),
      steps:steps.map((step,index)=>({...step,whyThisTime:context?.timing[index]})),
      ...proposalReviewSnapshot(steps,audience.audience,audience.audienceChannelCounts),...evidence,
      explanation:context?.explanation,forecast:context?.forecast??{status:'unavailable',method:'No verified forecast is available for this saved proposal.'},
      composition:composition?{revision:composition.revision,links:composition.links}:undefined};
  }
  return {
    async decisionDesk() {
      const [sourceStatus, proposalRows] = await Promise.all([store.status(), repository.listProposals(options.now?.() ?? new Date())]);
      const proposals = await Promise.all(proposalRows.map(proposalEntry));
      return {sourceStatus:authoringSourceStatus(sourceStatus),proposals,recentDecisions:await repository.recentProposalDecisions(),policy:{id:'proposal.selection.v1',detail:'Expected revenue descending when sufficient own attribution history is available in one comparable currency; then earliest send-by. Insufficient history has no forecast. Mixed currencies rank by send-by.'}};
    },
    async proposalDetail(id: string) {
      const proposal=await repository.getProposal(id,options.now?.() ?? new Date());
      return proposal?proposalEntry(proposal):undefined;
    },

    exportCsv: (actorId: string) => repository.exportCsv(actorId),

    calendar: async (view: CalendarView, day?: string) =>
      repository.calendar(view, day, (await repository.newsletterZone()).timeZone,options.now?.() ?? new Date()),

    async listCampaigns(filters: CampaignFilters = {}) {
      const [collection, { timeZone }] = await Promise.all([
        repository.listCampaigns(filters, options.now?.() ?? new Date()), repository.newsletterZone(),
      ]);
      return { ...collection, smsEnabled:options.smsEnabled, commerceEnabled:options.commerceEnabled === true, aiEnabled:options.aiEnabled === true,
        marketingConnectionRequired:options.marketingConnectionRequired === true, timezone:timeZone,
        campaigns:collection.campaigns.map(({inclusionRuleJson, exclusionRulesJson, ...campaign}) => ({...campaign,
          audienceSummary:inclusionRuleJson === null || exclusionRulesJson === null ? '' : summarizeAudienceRules(inclusionRuleJson,exclusionRulesJson,campaign.flow),
        })),
      };
    },

    campaignDetail,
    lateLetters: async () => await options.lateLetters?.() ?? [],
    scheduler: () => repository.scheduler(options.now?.() ?? new Date()),
    sponsorshipSlots: compositionRepository.sponsorshipSlots,
    bookSponsorship(booking: SponsorshipBooking, actorId: string) {
      return compositionRepository.saveDraft(booking.revisionId, {}, new Date(), true, actorId, { booking, actorId });
    },
    async editSchedule(id:string,operatorId:string,move?:CalendarMove) {
      if (move) return repository.moveScheduledStep(id, move, operatorId, (await repository.newsletterZone()).timeZone, options.now?.() ?? new Date());
      const detail=await campaignDetail(id);if(!detail?.revision)return undefined;
      const {revision,steps,links}=detail;
      const composition:DraftComposition={name:revision.name,emailSubject:revision.emailSubject,subjectTest:revision.subjectTest,emailBody:revision.emailBody,emailText:revision.emailText,
        preheader:revision.preheader,smsBody:revision.smsBody,senderName:revision.senderName,fromEmail:revision.fromEmail,replyToEmail:revision.replyToEmail,
        smsSender:revision.smsSender,physicalAddress:revision.physicalAddress,messageCategory:revision.messageCategory,inclusionRuleJson:revision.inclusionRuleJson,
        exclusionRulesJson:revision.exclusionRulesJson,sourceTypesJson:revision.sourceTypesJson,trackingEnabled:revision.trackingEnabled,utmPolicyJson:revision.utmPolicyJson,
        links:links.map(({label,destinationUrl})=>({label,destinationUrl})),
        steps:steps.map(step=>({channel:step.channel as 'email'|'sms',timezone:step.timezone,scheduleMode:step.scheduleMode,scheduledAt:step.scheduledAt.toISOString(),sendByAt:step.sendByAt.toISOString(),whyThisTime:step.whyThisTime}))};
      return compositionRepository.editSchedule(id,composition,operatorId);
    },

    async review(id: string) {
      const [detailRead, blockersRead] = await Promise.allSettled([campaignDetail(id, true), store.providerBlockers()]);
      if (detailRead.status === 'rejected') throw detailRead.reason;
      const detail = detailRead.value;
      if (!detail) return undefined;
      if (blockersRead.status === 'rejected') throw blockersRead.reason;
      const blockers = blockersRead.value;
      const required=new Set<string>(detail.steps.map(step=>step.channel==='email'?'mail.sender.v1':'sms.sender.v1'));
      const rules=detail.revision&&parseStructuredRules(detail.revision.inclusionRuleJson,detail.revision.exclusionRulesJson);
      if(rules?.ok&&rules.sourceTypes.length)required.add('commerce.store.v1');
      const checks=detail.checks.map(check=>authoringSourceCheck(check,rules?.ok?rules.sourceTypes:[]));
      const [smsPreview, blockedHosts] = await Promise.all([
        detail.revision && detail.steps.some(step=>step.channel==='sms') ? options.smsPreview?.(id,detail.revision.id) : undefined,
        detail.revision ? options.blockedHosts?.({revision:detail.revision,links:detail.links}) : undefined,
      ]);
      return { ...detail, checks, smsPreview, blockedHosts: blockedHosts ?? [], blockers: blockers.filter(blocker=>required.has(blocker.kind)) };
    },

    updateDraft(id: string, composition: DraftComposition, deferRead: boolean, actorId: string, save?: DraftSave) {
      return compositionRepository.saveDraft(id, composition, new Date(), deferRead, actorId, undefined, save);
    },

    async approvalBlockers(id: string) {
      const detail = await campaignDetail(id);
      if (!detail) return undefined;
      return { status: 'blocked' as const, blockers: await store.providerBlockers() };
    },

    async testSendBlockers(id: string) {
      const detail = await campaignDetail(id);
      if (!detail) return undefined;
      return { status: 'blocked' as const, blockers: await store.providerBlockers() };
    },

  };
}
