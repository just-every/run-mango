import { runLifecycleCron, type LifecycleRuntime } from '@/core/features/lifecycle';
import { summariseSignupRefusals } from '@/core/features/audience/signup-refusals';
import { schedulerObservation } from '@/core/features/lifecycle/scheduler-observation';
import { deliverOutboundWebhooks } from '@/core/features/integrations/outbound-webhooks/delivery';

/** Records the production Worker scheduler entry, never an HTTP read or a deployment. */
export async function runScheduled<Environment extends {DB:D1Database; MANGO_RESTORE_MODE?:string}>(
  controller:ScheduledController, environment:Environment, runtime:(environment:Environment)=>Promise<LifecycleRuntime>,
) {
  const observations=schedulerObservation(environment.DB);
  const runId=await observations.enter(controller.scheduledTime);
  try {
    if(environment.MANGO_RESTORE_MODE==='1') {await observations.finish(runId,'blocked-restore');return;}
    const services=await runtime(environment);
    const [lifecycle, webhooks] = await Promise.allSettled([
      (async () => {
        await services.synchronizeIncumbent?.();
        return runLifecycleCron(controller, services);
      })(),
      deliverOutboundWebhooks(environment.DB, services.platform.config.sessionSigningKey),
    ]);
    if (lifecycle.status === 'rejected') throw lifecycle.reason;
    if (webhooks.status === 'rejected') throw webhooks.reason;
    await summariseSignupRefusals(environment.DB,controller.scheduledTime);
    await observations.finish(runId,lifecycle.value);
  } catch(error) {
    await observations.finish(runId,'failed');
    throw error;
  }
}
