import type { Channel, LifecycleRuntime } from '@/core/features/lifecycle/types';
import type { LifecycleRepository } from '@/core/features/lifecycle/repository';
import { createCompanyMailStore } from './store';
import { companyMailWait } from './words';

const inspectionWaits: Record<string, string> = { 'relay-key-refused': 'company-mail-key', 'relay-unreachable': 'company-mail-relay' };

/** Shows on the campaign why its remaining people wait. Other providers' deferrals keep their own notices. */
export async function noteCompanyMailWait(repository: LifecycleRepository, at: { campaignId: string; revisionId: string; channel: Channel },
  reason: string, retryAt: Date) {
  const code = Object.hasOwn(inspectionWaits, reason) ? inspectionWaits[reason] : reason, detail = companyMailWait(code);
  if (detail) await repository.pauseChannel({ campaignId: at.campaignId, revisionId: at.revisionId, channel: at.channel, reason: code, detail, resumeCheckAt: retryAt, now: new Date() });
}

/** Records an opt-out the relay reported as Mango's own unsubscribe: it ends the list and outside mail alike, and only
 * a subscription the person confirms afterwards opens the list again. */
export async function recordRelayOptOut(runtime: Pick<LifecycleRuntime, 'platform' | 'audience'>, email: string, now = new Date()) {
  const store = createCompanyMailStore(runtime.platform.database), address = await store.address(email);
  await runtime.audience.recordChannelOptOut({ destination: email, channel: 'email', reason: 'provider-unsubscribe', occurredAt: now });
  if (address) await store.settleOptOuts([address.id], Math.max(Date.now(), now.getTime()));
}
