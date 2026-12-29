import { frequencyHeldDetail, frequencyLeftOutDetail, untimedAudience, valuelessTokenDetail } from '@/core/features/campaigns/approval-finding-words';
import { subjectTestCheck } from './subject-test-dispatch';
import { planRecipientLocalSteps } from './schedule';
import { localWords } from './send-window';
import { evaluateAudience } from './evaluate-audience';
import { messageFallbackKeys } from '@/core/features/campaigns/message-content';
import { audienceForPreview, authoringSourceIssues } from '@/core/features/campaigns/authoring-source-status';
import { runApprovalChecks } from './checks';
import { prepareApprovalChecks } from './checks-preparation';
import type { LifecycleRepository } from './repository';
import type { LifecycleRuntime, CampaignRevisionSnapshot } from './types';

export async function evaluateApproval(runtime: LifecycleRuntime, repository: LifecycleRepository, snapshot: CampaignRevisionSnapshot, now: Date, purpose: 'preview' | 'approval' = 'approval') {
      // Only a draft preview can estimate readers before the editor picks a
      // time. Approval and the delivery plan always use real saved steps.
      const channels = snapshot.steps.map(step => step.channel);
      const estimate = purpose === 'preview' && !channels.length
        ? await repository.draftEstimateChannels(snapshot.revision.id) : [];
      const estimating = estimate.length > 0;
      const [audienceResult, preparation] = await Promise.allSettled([
        evaluateAudience(runtime,repository,{...snapshot.revision,channels:estimating ? estimate : channels,recipientLocal:snapshot.steps.some(step=>step.scheduleMode === 'recipient-local')},now),
        prepareApprovalChecks(snapshot, runtime.platform),
      ]);
      if (audienceResult.status === 'rejected') throw audienceResult.reason;
      const {parsedRules, selectedChannels, exclusionCounts, blockingEligibility, personalisations, frequencyHeld} = audienceResult.value;
      const audience = purpose === 'preview' ? audienceForPreview(audienceResult.value) : audienceResult.value.audience;
      const unavailablePreview = purpose === 'preview' && audience.status !== 'ok';
      const candidates = unavailablePreview ? [] : audienceResult.value.candidates;
      if (preparation.status === 'rejected') throw preparation.reason;
      snapshot.revision.sourceTypesJson = JSON.stringify(parsedRules.ok ? parsedRules.sourceTypes : []);
      const {checks: scheduleChecks, schedule} = planRecipientLocalSteps(audience.status === 'ok' ? snapshot.steps : [], candidates, now);
      const checkResult = await runApprovalChecks({
        snapshot, candidates, recipientLocalSchedule: schedule, platform: runtime.platform, repository, now, prepared: preparation.value,
        sizeForSave: purpose === 'preview' || audience.status !== 'ok' || blockingEligibility.size > 0,
      });
      checkResult.checks.push(...scheduleChecks);
      // Sender-only reapproval preserves the original experiment and frozen audience.
      if (snapshot.revision.state === 'draft' && snapshot.revision.subjectTest) {
        checkResult.checks.push(subjectTestCheck(snapshot, candidates, now));
      }
      const sourceIssues = audience.status !== 'ok' && 'sourceIssues' in audience ? audience.sourceIssues : undefined;
      checkResult.checks.push({
        // This finding contains only source names and our closed reason
        // vocabulary. Legacy resolution findings still get scrubbed on read.
        kind: sourceIssues?.length ? 'audience.source-freshness' : 'audience.resolution',
        status: audience.status === 'ok' ? 'passed' : 'blocked',
        blocking: audience.status !== 'ok',
        detail: audience.status === 'ok'
          ? estimating ? `Estimated ${candidates.length} eligible ${candidates.length === 1 ? 'contact' : 'contacts'} as of ${audience.asOf.toISOString()}.`
            : `Resolved ${audience.candidates.length} eligible candidate identities from source data as of ${audience.asOf.toISOString()}.`
          : sourceIssues?.length ? authoringSourceIssues(sourceIssues)
          : audience.sourceTypes.length
            ? authoringSourceIssues(audience.sourceTypes.map(sourceType=>({sourceType,reason:audience.status==='stale'?'source-not-current':'source-unavailable'})))
            : audience.detail,
      });
      if (!unavailablePreview) checkResult.checks.push({
        kind: 'audience.exclusions',
        status: 'passed',
        blocking: false,
        detail: JSON.stringify(Object.fromEntries(exclusionCounts)),
      });
      if (!unavailablePreview || blockingEligibility.size) checkResult.checks.push({
        kind: 'audience.recheck',
        status: blockingEligibility.size ? 'blocked' : 'passed',
        blocking: blockingEligibility.size > 0,
        detail: blockingEligibility.size
          ? unavailablePreview ? 'Eligibility changed during the check. No audience counts were saved.'
            : `Source eligibility changed during approval: ${[...blockingEligibility].join(', ')}.`
          : estimating ? 'The estimate includes current consent, exclusions and frequency limits.'
          : 'Every frozen candidate was rechecked against commerce, dormancy, consent, and frequency policy.',
      });
      // A whole minute, rounded up, on the clock that the letter's own times use.
      const limitClears = frequencyHeld.count ? localWords(Math.ceil(frequencyHeld.clearAt / 60_000) * 60_000, snapshot.steps[0]?.timezone ?? 'UTC') : '';
      const canScheduleAudience = candidates.length > 0 && !estimating;
      if (audience.status === 'ok') checkResult.checks.push({
        kind: 'audience.eligible',
        status: canScheduleAudience ? 'passed' : 'blocked',
        blocking: !canScheduleAudience,
        detail: estimating && candidates.length ? untimedAudience
          : candidates.length ? `${candidates.length} eligible candidates have at least one eligible channel.` : 'No eligible candidate can be scheduled.' + frequencyHeldDetail(frequencyHeld, limitClears),
      });
      if (!estimating && candidates.length && frequencyHeld.count) checkResult.checks.push({
        kind: 'audience.frequency-held',
        status: 'advisory',
        blocking: false,
        detail: frequencyLeftOutDetail(frequencyHeld, Math.min(...snapshot.steps.map(step => step.scheduledAt.getTime())), limitClears),
      });

 const fallbacks = selectedChannels.map(channel => ({channel, readers: candidates.filter(candidate=>candidate.channels[channel])
   .map(candidate=>messageFallbackKeys(snapshot.revision,channel,personalisations.get(`${candidate.contactId}:${channel}`)??{}))}));
 const personalisationUsage = fallbacks.map(({channel,readers}) => ({channel,
   eligibleContactCount: readers.length, fallbackContactCount: readers.filter(keys=>keys.length).length}));
 // A misnamed property greets everybody with the fallback, and no other check would say so.
 const valueless = [...new Set(fallbacks.flatMap(({readers}) => readers.length ? readers.reduce((left,keys)=>left.filter(key=>keys.includes(key))) : []))];
 if (valueless.length) checkResult.checks.push({kind:'message.personalisation-unused',status:'advisory',blocking:false,detail:valuelessTokenDetail(valueless)});
 return {candidates, schedule, scheduleChecks, checkResult, audience, exclusionCounts, personalisationUsage};
}
