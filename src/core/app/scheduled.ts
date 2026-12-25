import {sendApprovalRequestMail} from '@/core/features/auth/approval-request-mail';
import { runLifecycleCron, type LifecycleRuntime } from '@/core/features/lifecycle';
import { pendingErasure } from '@/core/features/audience/erasure/maintenance';
import { createReferralRewards } from '@/core/features/audience/referral-rewards';
import { clearPassedAllowances } from '@/core/features/audience/signup-security';
import { summariseSignupRefusals } from '@/core/features/audience/signup-refusals';
import { tellLateLetters } from '@/core/features/lifecycle/late-notices';
import { schedulerObservation } from '@/core/features/lifecycle/scheduler-observation';
import { createCampaignReuseService } from '@/core/features/campaigns/reuse-service';
import { withErasureWriteFence } from '@/core/features/audience/erasure/write-fence';
import { expireAgentPlans } from '@/core/features/audience/agent-import/settle';
import { expireObservations } from '@/core/features/store/shopify/log-retention';
import { reconcileSegmentMembership } from '@/core/features/audience/segment-membership';
import { expireReplayCalls } from '../../vendor/base/agent-door/index.ts';
import { expireSignInRows } from '../../vendor/base/operator-auth/index.mjs';

/** Records the production Worker scheduler entry, never an HTTP read or a deployment. */
export async function runScheduled<Environment extends {DB:D1Database; MANGO_RESTORE_MODE?:string}>(
  controller:ScheduledController, environment:Environment, runtime:(environment:Environment)=>Promise<LifecycleRuntime>,
) {
  const observations=schedulerObservation(environment.DB);
  const runId=await observations.enter(controller.scheduledTime);
  try {
    if(environment.MANGO_RESTORE_MODE==='1') {await observations.finish(runId,'blocked-restore');return;}
    const services=await runtime(environment);
    // Before copies whose time has passed are closed: after a standstill the owner still hears of them. Nothing else waits for it.
    await tellLateLetters(services.platform).catch(()=>console.error('Could not look for letters that miss their send-by time.'));
    // While the previous provider cannot be read, mail waits. The jobs below that send no campaign go on.
    const unread=await (async()=>{await services.synchronizeIncumbent?.();})().then(()=>null,(error:unknown)=>({error}));
    const outcome=unread?'failed':await runLifecycleCron(controller,services);
    let failure=unread;
    if (outcome === 'completed') {
      const { platform } = services;
      const { recurrence } = createCampaignReuseService(platform);
      // A newsletter that cannot be drafted now, such as one whose product left the store, is tried again next minute.
      failure=await withErasureWriteFence(platform.database.$client, () => recurrence.prepareDue(controller.scheduledTime)).then(()=>null,(error:unknown)=>({error}));
      await reconcileSegmentMembership(platform, new Date());
    }
    await withErasureWriteFence(environment.DB, () => expireAgentPlans(services.platform, controller.scheduledTime));
    // Agent requests that can no longer run let go of what they carried.
    await withErasureWriteFence(environment.DB, () => expireReplayCalls({options:{db:environment.DB},now:Date.now}));
    await withErasureWriteFence(environment.DB, () => expireObservations(environment.DB));
    await summariseSignupRefusals(environment.DB,controller.scheduledTime);
    await sendApprovalRequestMail(services.platform);
    await clearPassedAllowances(environment.DB);
    // Once an hour: sign-ins that ended more than 30 days ago leave with their links and proofs.
    if (new Date(controller.scheduledTime).getUTCMinutes() === 17) await withErasureWriteFence(environment.DB, () => expireSignInRows(environment.DB));
    await withErasureWriteFence(environment.DB, async () => {
      // Reward mail goes to readers, so it waits as well.
      if (!unread && !await pendingErasure(environment.DB)) await createReferralRewards(services.platform).deliverQueued();
    });
    if(failure)throw failure.error;
    await observations.finish(runId,outcome);
  } catch(error) {
    await observations.finish(runId,'failed');
    throw error;
  }
}
