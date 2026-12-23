import type { AgentSave } from './draft-receipt';
import {installationDormancyPolicy} from '@/core/features/audience/dormancy-policy';
import {loadAnalyticsPolicy} from '@/core/features/settings/analytics-settings';
import { savedEmailSize } from './saved-email-size';
import { normalizeAuthoredContent } from './authoring-content';
import { createCampaignReuseService } from './reuse-service';
import { computeProposalForecast } from '@/core/features/proposals/forecast';
import { emailConsentScope } from '../lifecycle/email-consent-scope';
import { evaluateAudience } from '@/core/features/lifecycle/evaluate-audience';
import { signalStarters } from './signal-starters';
import type { Platform } from '@/core/shared/platform';
import type { LifecycleRuntime } from '@/core/features/lifecycle/types';
import { newsletterTimeZone } from '@/core/features/settings/newsletter-time-zone';
import { createLifecycleRepository } from '@/core/features/lifecycle/repository';
import { createProposalRepository, createProposalService } from '@/core/features/proposals';
import type { CommerceSourceType } from '@/core/features/store/service';
import type { createStoreService } from '@/core/features/store/service';
import { createCampaignCompositionRepository } from './composition-repository';
import { adoptProposal } from './adopt-proposal';
import type { DraftComposition } from './draft-composition';
import { authoringSourceIssues } from './authoring-source-status';
import { ProposalAudienceUnavailable } from '@/core/features/proposals/unavailable';

export function createAuthoringService(platform: Platform, runtime: LifecycleRuntime, store: ReturnType<typeof createStoreService>) {
  const composition = createCampaignCompositionRepository(platform.database, {publicBaseUrl:platform.config.publicBaseUrl.toString(),openTrackingEnabled:true});
  const newsletterZone = async () => (await newsletterTimeZone(platform.database.$client)).timeZone;
  const defaults = () => {
    const sender = platform.config.mailSender;
    return {senderName:sender.displayName, fromEmail:sender.fromEmail, replyToEmail:sender.replyToEmail, physicalAddress:sender.physicalAddress};
  };
  const starters = signalStarters(platform.database,store,Boolean(platform.commerce));
  return {
    reuse:createCampaignReuseService(platform),
    starters:starters.list,
    async emailSize(draft: DraftComposition, campaignId?:string) {
      const saved=campaignId?(await composition.editable(campaignId))?.revision:undefined;
      if(campaignId&&!saved)return undefined;
      const value=normalizeAuthoredContent({...defaults(),...saved,...draft});
      return savedEmailSize(platform.database,{campaignId,emailSubject:value.emailSubject??'',emailBody:value.emailBody??'',emailText:value.emailText??'',preheader:value.preheader??'',physicalAddress:value.physicalAddress??'',smsBody:'',trackingEnabled:value.trackingEnabled,inclusionRuleJson:value.inclusionRuleJson,exclusionRulesJson:value.exclusionRulesJson,utmPolicyJson:value.utmPolicyJson===undefined?JSON.stringify(await loadAnalyticsPolicy(platform.database.$client)):value.utmPolicyJson,name:value.name,id:saved?.id??'x'.repeat(26)},{publicBaseUrl:platform.config.publicBaseUrl.toString(),openTrackingEnabled:true},false);
    },
    async fromSignal(id:string,operatorId:string) {
      const source=await starters.read(id);
      if (!source) return {kind:'unavailable' as const,detail:'This store signal is unavailable or stale. Sync it before starting a campaign.'};
      return {kind:'draft' as const,...await composition.createDraft({...defaults(),name:source.title,emailBody:source.emailBody,inclusionRuleJson:source.inclusionRuleJson},operatorId)};
    },
    sender: defaults,
    newsletterZone,
    /** Recipient-local steps fall back to the newsletter time zone, or keep the one already saved on this draft. */
    async fallbackZoneIssues(steps: DraftComposition['steps'] = [], revisionId = '') {
      const local = steps.flatMap((step, index) => step.scheduleMode === 'recipient-local' ? [{index, zone:step.timezone}] : []);
      if (!local.length) return [];
      const [current, saved] = await Promise.all([newsletterZone(), platform.database.$client.prepare(
        "SELECT timezone FROM campaign_steps WHERE revision_id=? AND schedule_mode='recipient-local'").bind(revisionId).all<{timezone:string}>()]);
      const allowed = [current, ...saved.results.map(row => row.timezone)];
      return local.filter(step => !allowed.includes(step.zone)).map(({index}) => ({code:'custom' as const, path:['steps', index, 'timezone'], input:undefined,
        message:`Recipient-local scheduling uses the newsletter time zone (${current}) as fallback.`}));
    },
    create: (draft: DraftComposition, operatorId: string, save?: AgentSave) => composition.createDraft({...defaults(), ...draft}, operatorId, save),
    dismiss: async (id:string, operatorId:string, reason:string) => {
      if(!reason.trim()) return false;
      const repository=createProposalRepository(platform.database);
      await repository.expireDue(new Date());
      return repository.transition(id,'dismissed',operatorId,reason,new Date());
    },
    adopt: (id: string, operatorId: string) => adoptProposal(platform.database, id, operatorId, defaults(),{publicBaseUrl:platform.config.publicBaseUrl.toString(),openTrackingEnabled:true}),
    async audience(draft: {campaignId?:string;messageCategory?:string; senderName?:string; dormancyPolicyJson?:string; inclusionRuleJson:string; exclusionRulesJson:string; channels:('email'|'sms')[]; stepCounts?:{email:number;sms:number}}, includeConsentScope = false) {
      const unavailableCounts = {candidateCount:null, excludedCount:null, eligibleCount:null, channelCounts:null};
      const channels = [...new Set(draft.channels)];
      // Existing channel-only API clients request one step for each selected channel.
      const stepCounts = draft.stepCounts ?? {email:Number(channels.includes('email')),sms:Number(channels.includes('sms'))};
      // A saved campaign counts with its own choice about inactive readers, anything else with the company's default.
      const saved=draft.campaignId?(await composition.editable(draft.campaignId))?.revision:undefined;
      const dormancyPolicyJson=draft.dormancyPolicyJson??saved?.dormancyPolicyJson??JSON.stringify(await installationDormancyPolicy(platform.database.$client));
      const result=await evaluateAudience(runtime,createLifecycleRepository(platform.database),{...draft,dormancyPolicyJson,channels},new Date());
      const {audience,candidates,exclusionCounts,blockingEligibility}=result;
      if(audience.status!=='ok') return {status:audience.status,...unavailableCounts,detail:'sourceIssues' in audience && audience.sourceIssues?.length
        ? authoringSourceIssues(audience.sourceIssues)
        : audience.sourceTypes.length?authoringSourceIssues(audience.sourceTypes.map(sourceType=>({sourceType,reason:audience.status==='stale'?'source-not-current':'source-unavailable'}))):audience.detail};
      if(blockingEligibility.size && result.parsedRules.ok) {
        const reason=[...blockingEligibility][0];
        return {status:reason==='source-unavailable'?'unavailable':'stale',...unavailableCounts,detail:authoringSourceIssues(result.parsedRules.sourceTypes.map(sourceType=>({sourceType,reason})))};
      }
      const candidateCount=audience.candidateCount??audience.candidates.length;
      return {status:'ok',asOf:audience.asOf,candidateCount,excludedCount:candidateCount-candidates.length,eligibleCount:candidates.length,
        ...(includeConsentScope && draft.senderName && draft.messageCategory ? {
          consentScopeMatches: emailConsentScope(candidates, { senderName: draft.senderName, messageCategory: draft.messageCategory }).passed,
        } : {}),
        channelCounts:channels.map(channel=>({channel,stepCount:stepCounts[channel],eligibleContactCount:candidates.filter(candidate=>candidate.channels[channel]).length,recipientStepCount:candidates.filter(candidate=>candidate.channels[channel]).length*stepCounts[channel]})),
        exclusions:[...exclusionCounts].map(([reason,count])=>({reason,count}))};
    },
    async generate(operatorId: string) {
      if (!platform.ai) return {kind:'unavailable', detail:'AI suggestions are unavailable. You can create a campaign manually.'};
      if (!platform.commerce) return {kind:'unavailable', detail:'Connect commerce and sync store evidence before generating a suggestion. Manual authoring is available.'};
      const rows = await platform.database.$client.prepare('SELECT id, source_type, payload, occurred_at FROM source_records ORDER BY occurred_at DESC LIMIT 30').all<{id:string;source_type:string;payload:string;occurred_at:number}>();
      if (!rows.results.length) return {kind:'unavailable', detail:'Sync store evidence before generating a suggestion. Manual authoring is available.'};
      const issues = await store.freshness([...new Set(rows.results.map(row => row.source_type))] as CommerceSourceType[], new Date());
      if (issues.length) {
        // An unavailable adapter fails this generation with its last error; nothing is proposed or sent.
        const failed = issues.filter(issue => issue.reason === 'source-sync-failed' || issue.reason === 'source-unavailable');
        if (failed.length) await store.syncRuns.recordFailedOperation({operation:'generation', provider:platform.commerce.capabilities().provider ?? 'commerce',
          sourceType:failed[0].sourceType, error:failed.map(issue => issue.detail).join(' '), now:new Date()});
        return {kind:'unavailable', detail:authoringSourceIssues(issues)};
      }
      return createProposalService(createProposalRepository(platform.database), platform.ai).generate({
        evidence:rows.results.map(row => ({key:row.id, sourceRecordId:row.id, sourceType:row.source_type, observedValue:JSON.parse(row.payload), occurredAt:new Date(row.occurred_at)})),
        actorId:operatorId,
        prepare:async (output, now) => {
          const evaluated = await evaluateAudience(runtime,createLifecycleRepository(platform.database),{inclusionRuleJson:JSON.stringify(output.audience.inclusion),exclusionRulesJson:JSON.stringify(output.audience.exclusions),channels:[...new Set(output.steps.map(step=>step.channel))]},now);
          if(evaluated.audience.status!=='ok') {
            const issues='sourceIssues' in evaluated.audience ? evaluated.audience.sourceIssues : undefined;
            throw new ProposalAudienceUnavailable(issues?.length ? authoringSourceIssues(issues) : 'Proposal audience evidence is unavailable.');
          }
          if(evaluated.blockingEligibility.size) throw new ProposalAudienceUnavailable(authoringSourceIssues(
            evaluated.parsedRules.ok ? evaluated.parsedRules.sourceTypes.map(sourceType=>({sourceType,reason:[...evaluated.blockingEligibility][0]})) : [],
          ));
          const candidateCount=evaluated.audience.candidateCount??evaluated.audience.candidates.length;
          const channelCounts=[...new Set(output.steps.map(step=>step.channel))].map(channel=>({channel,recipientStepCount:output.steps.filter(step=>step.channel===channel).length*evaluated.candidates.filter(candidate=>candidate.channels[channel]).length}));
          return {audience:{asOf:evaluated.audience.asOf,candidateCount,excludedCount:candidateCount-evaluated.candidates.length,eligibleCount:evaluated.candidates.length,channelCounts,exclusions:[...evaluated.exclusionCounts].map(([reason,count])=>({reason,count}))},forecast:await computeProposalForecast(platform.database,channelCounts.reduce((sum,row)=>sum+row.recipientStepCount,0),now)};
        },
        configuredKnowledge:Object.entries({...defaults(), timezone:await newsletterZone()}).map(([key,value]) => ({key,value})),
        sendByAt:new Date(Date.now() + 7*86400000),
      });
    },
  };
}
