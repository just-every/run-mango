import type { AppBindings, Platform } from '@/core/shared/platform';
import type { LifecycleRuntime } from '@/core/features/lifecycle/types';
import { createLifecycleRepository } from '@/core/features/lifecycle/repository';
import { sha256 } from '@/core/shared/ids';
import { createRelayClient, emailsPerCall, messagesPerCall } from '@/core/platform/adapters/rer-company-mail';
import { logRelayRefusal } from '@/core/platform/adapters/rer-subscribers';
import { withErasureWriteFence } from '@/core/features/audience/erasure/write-fence';
import { pendingErasure } from '@/core/features/audience/erasure/maintenance';
import { companyMailRelay } from './connection';
import { createRelayState, subscriberCallsPerTick } from './relay-state';
import { recordRelayOptOut } from './waiting';

const minute = 60_000, day = 86_400_000;
// This and subscriberCallsPerTick share one scheduled invocation's subrequests (50 on Workers Free) with the other Cron consumers.
const optOutsRecordedPerTick = 10;

/** Each minute: gives the relay Mango's new opt-outs, reads back the relay's, and settles what became of accepted mail. */
export async function syncCompanyMail(runtime: Pick<LifecycleRuntime, 'platform' | 'audience'>) {
  const { platform } = runtime, connection = companyMailRelay(platform.config);
  if (!connection) return;
  const relay = createRelayClient({ apiKey: connection.apiKey, relayUrl: connection.relayUrl }), state = createRelayState(platform.database, relay, platform.config.contactHashSalt), { store } = state;
  const now = Date.now();
  await store.releaseNotices(now);
  try {
    await state.giveOptOuts();
    const [emails, sends, known] = await Promise.all([store.subscribedToCheck(now - 60 * minute, emailsPerCall), store.sendsToSettle(now - minute, messagesPerCall), store.switchState()]);
    if (emails.length || sends.length || !known || known.checkedAt <= now - 5 * minute) {
      const answer = await state.ask(emails, sends.map(send => send.messageId));
      await settle(platform, sends, answer.sends);
    }
    for (const row of await store.optOutsToRecord(optOutsRecordedPerTick)) {
      // The relay remembers an opt-out for good and ends every list with it, so a list it calls confirmed was confirmed since.
      if (await relay.subscriberState(row.email) === 'confirmed') await store.settleOptOuts([row.id], Date.now());
      else await recordRelayOptOut(runtime, row.email, row.seenAt);
    }
    for (const email of await store.subscribersToCheck(now - day, subscriberCallsPerTick)) {
      const subscription = await relay.subscriberState(email);
      await store.saveSubscriber(email, subscription === 'confirmed', Date.now());
      if (subscription === 'unsubscribed') await recordRelayOptOut(runtime, email);
    }
  } catch (error) {
    logRelayRefusal('company-mail', error instanceof Error && 'status' in error ? error as { status?: number; code?: string } : {}, 'Company mail is read again next tick.');
  }

  async function settle(platform: Platform, sends: Array<{ id: string; messageId: string }>, answers: Awaited<ReturnType<typeof relay.outsideStatus>>['sends']) {
    const repository = createLifecycleRepository(platform.database), byMessage = new Map(answers.map(answer => [answer.messageId, answer]));
    for (const send of sends) {
      const result = byMessage.get(send.messageId), at = new Date();
      // Accepted stays accepted: neither the provider taking it nor an unconfirmed end proves delivery, and none is sent again.
      if (result?.outcome === 'refused') {
        const detail = { source: 'relay-status', reason: result.reason ?? null };
        await repository.recordProviderFact(send.id, 'rer', { identity: `rer:${send.id}:refused`, providerMessageId: send.messageId, kind: 'failed',
          occurredAt: at, payloadDigest: await sha256(JSON.stringify([send.messageId, detail])), detail }, at);
        await repository.noteRefusedAfterAcceptance(send.id, result.reason ?? 'relay-refused', at);
        if (result.reason === 'business_mail_recipient_opted_out' || result.reason === 'subscriber_unsubscribed') {
          const envelope = await repository.getDeliveryEnvelope(send.id);
          const email = envelope?.recipient.destination;
          if (email) await store.saveOptOutAnswer([email], [email], at.getTime());
        }
      }
      await store.settleSend(send.id, result, at.getTime());
    }
  }
}

/** The Cron seam. Restore mode and a pending erasure exchange nothing. */
export async function runCompanyMailSync(environment: AppBindings, runtime: (environment: AppBindings) => Promise<LifecycleRuntime>,
  platformFor: (environment: AppBindings) => Platform) {
  if (environment.MANGO_RESTORE_MODE === '1' || !companyMailRelay(platformFor(environment).config)) return;
  const services = await runtime(environment);
  // A connected SendGrid or Resend account replaces the relay for newsletters.
  if (!companyMailRelay(services.platform.config) || await pendingErasure(environment.DB)) return;
  await withErasureWriteFence(environment.DB, () => syncCompanyMail(services));
}
