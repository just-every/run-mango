import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { ProviderTransportError } from '@/core/shared/platform';
import { recordRelayOptOut } from '@/core/features/company-mail/waiting';
import { createCompanyMailStore } from '@/core/features/company-mail/store';
import { loadSenderSettings } from '@/core/features/settings/sender-persistence';
import { revisionMatchesSender } from '@/core/features/settings/sender-validation';
import { recheckDeliveryEligibility } from './delivery-eligibility';
import { parseDeliveryRequest } from './message-renderer';
import type { LifecycleRepository } from './repository';
import type { Channel, LifecycleRuntime } from './types';

type Envelope = NonNullable<Awaited<ReturnType<LifecycleRepository['getDeliveryEnvelope']>>>;
const repeatAfterMs = 5 * 60_000;

/** Run Edit Run's relay has no lookup by key: the same request under the same key is how its answer is learned, and it
 * reaches the person once. A repeat still counts as sending, so every gate of a first send decides again, and past the
 * send-by time nothing is asked and the outcome is closed as unconfirmed. */
export async function settleUnansweredHandoff(runtime: LifecycleRuntime, repository: LifecycleRepository, envelope: Envelope,
  agentHold: (revisionId: string, channel: Channel, now: Date) => Promise<boolean>) {
  const { recipient, revision } = envelope, now = new Date();
  if (recipient.transportDisposition !== 'handoff-unknown') return;
  if (now.getTime() > recipient.sendByAt.getTime() + runtime.platform.config.unresolvedProviderOutcomeHours * 3_600_000) {
    await repository.failUnconfirmed(recipient.id, now);
    await repository.completeCampaigns(now);
    return;
  }
  // Turn the row over in the reconciliation order whatever happens next.
  await repository.saveReconciliationCursor(recipient.id, undefined, now);
  const store = createCompanyMailStore(runtime.platform.database), earlier = await store.send(recipient.id);
  if (earlier && earlier.attemptedAt > now.getTime() - repeatAfterMs) return;
  const leaseToken = await repository.claimUnanswered(recipient.id, now);
  if (!leaseToken) return;
  const release = () => repository.noteUnknownFailure(recipient.id, leaseToken, 'Provider hand-off could not be confirmed.', new Date());
  try {
    if (!revisionMatchesSender(revision, await loadSenderSettings(runtime.platform))
      || !await repository.hasSenderApprovalAuthority(recipient.campaignId, recipient.revisionId)
      || await agentHold(recipient.revisionId, recipient.channel, now)
      // This person's own unanswered send is not a second email to them.
      || !(await recheckDeliveryEligibility(runtime, repository, envelope, now, recipient.id)).eligible
      || !await repository.stillDispatching(recipient.id, leaseToken, new Date())) return await release();
    const handoff = await runtime.platform.mailer.send(parseDeliveryRequest(recipient.outboundRequestJson!));
    await repository.recordHandoff({ id: recipient.id, leaseToken, provider: 'rer', providerMessageId: handoff.providerMessageId,
      disposition: handoff.disposition, acceptedAt: handoff.providerAcceptedAt, now: new Date() });
    await repository.completeCampaigns(new Date());
  } catch (error) {
    if (error instanceof ProviderTransportError && error.failure.optedOut) await recordRelayOptOut(runtime, recipient.destination);
    await release();
    // Pacing, a limit or another lost reply: the outcome is still unknown, and the next pass asks again.
    if (!(error instanceof ProviderDeferredError || error instanceof ProviderTransportError)) console.error(JSON.stringify({ event: 'mango.company_mail_unanswered', cause: error instanceof Error ? error.message.slice(0, 80) : typeof error }));
  }
}
