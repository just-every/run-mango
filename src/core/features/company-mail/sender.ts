import type { Database } from '@/core/platform/db/client';
import { createRelayClient, RelayCallError, type CompanyMailRoute, type RelayReply } from '@/core/platform/adapters/rer-company-mail';
import { logRelayRefusal } from '@/core/platform/adapters/rer-subscribers';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { ProviderTransportError, type AppConfig, type DeliveryRequest, type ProviderHandoff, type SenderAdapter } from '@/core/shared/platform';
import type { companyMailRelay } from './connection';
import { createRelayInspection } from './evidence';
import { createRelayState } from './relay-state';
import type { SendRecord } from './store';
import type { CompanyMailWait } from './words';

const minute = 60_000, day = 86_400_000;
/** The relay keeps a message key for 30 days after its send ends. */
const keyLifetimeMs = 30 * day;

type Answer = { kind: 'accepted'; messageId?: string } | { kind: 'refused'; reply: RelayReply } | { kind: 'unknown'; cause: string };

const wait = (code: CompanyMailWait, until: number) => new ProviderDeferredError(new Date(until), code);
const refuse = (code: string, detail: string, optedOut = false) =>
  new ProviderTransportError({ outcome: 'known-not-accepted', permanent: true, code, detail, ...(optedOut ? { optedOut } : {}) });
const left = () => refuse('company_mail_opted_out', 'This person opted out of your company’s mail. Mango will not write to them again unless they confirm a new subscription.', true);

/** Newsletters and campaigns as the company's own domain, through its Run Edit Run relay. The relay chooses From, adds
 * the footer and unsubscribe link, and refuses while its owner has not allowed mail to people outside the company. */
export function createCompanyMail(config: AppConfig, database: Database, connection: NonNullable<ReturnType<typeof companyMailRelay>>) {
  const relay = createRelayClient({ apiKey: connection.apiKey, relayUrl: connection.relayUrl });
  const state = createRelayState(database, relay), { store } = state;

  /** A read that must succeed before anything is sent. Its failure sent nothing, so the person waits. */
  async function before<T>(read: () => Promise<T>): Promise<T> {
    try { return await read(); } catch (error) {
      if (error instanceof ProviderDeferredError || error instanceof ProviderTransportError) throw error;
      if (!(error instanceof RelayCallError)) { logRelayRefusal('company-mail', {}, `transport ${error instanceof Error ? error.name : typeof error}`); throw wait('company-mail-relay', Date.now() + 2 * minute); }
      logRelayRefusal('company-mail', error, 'The relay did not answer a check that comes before sending.');
      if (error.status === 401) throw wait('company-mail-key', Date.now() + 15 * minute);
      if (error.status === 409) throw wait('company-mail-domain', Date.now() + 15 * minute);
      throw wait('company-mail-relay', Date.now() + Math.max(minute, (error.retryAfterSeconds ?? 0) * 1000));
    }
  }

  async function attempt(route: CompanyMailRoute, request: DeliveryRequest, messageKey: string): Promise<Answer> {
    const { subject = '', text, html, replyTo } = request.content;
    try {
      const reply = await relay.send(route, { to: request.to, subject, text, html, messageKey, replyTo });
      if (reply.status === 202) {
        if (reply.replyToIgnored) logRelayRefusal(route === 'list' ? 'subscribers/send' : 'mail', reply, 'Replies do not reach the saved reply address: save it as the support email in Run Edit Run, or use one on the company’s domain.');
        return { kind: 'accepted', messageId: reply.messageId };
      }
      if (reply.status >= 400 && reply.status < 500) return { kind: 'refused', reply };
      return { kind: 'unknown', cause: `status ${reply.status}` };
    } catch (error) { return { kind: 'unknown', cause: `transport ${error instanceof Error ? error.name : typeof error}` }; }
  }

  /** The list the relay keeps for this person decides the route; Mango never guesses it. */
  async function chooseRoute(request: DeliveryRequest): Promise<CompanyMailRoute> {
    const optedOut = await before(() => state.optedOut(request.to, request.recipientStepId));
    const subscription = await before(() => relay.subscriberState(request.to));
    await store.saveSubscriber(request.to, subscription === 'confirmed', Date.now());
    // An opt-out ends outside mail for good, and at the relay every list too. A list it calls confirmed was confirmed since.
    if (subscription === 'unsubscribed' || (optedOut && subscription !== 'confirmed')) throw left();
    return subscription === 'confirmed' ? 'list' : 'outside';
  }

  async function assertOpen(route: CompanyMailRoute) {
    const now = Date.now(), held = await store.hold(route, now);
    if (held) throw wait(held.reason as CompanyMailWait, held.until);
    if (route === 'outside' && await before(() => state.outside(5 * minute)) === 'off') throw wait('company-mail-off', now + 15 * minute);
  }

  /** What a definite refusal of a first attempt means for this person and for everyone behind them. */
  async function refused(route: CompanyMailRoute, reply: RelayReply): Promise<never> {
    const now = Date.now(), cause = `${route} send refused`;
    logRelayRefusal(route === 'list' ? 'subscribers/send' : 'mail', reply, cause);
    if (reply.status === 429) {
      const until = now + Math.max(1, reply.retryAfterSeconds ?? 3600) * 1000;
      // This person's own limit holds only them. The company's, the owner's or the platform's holds the route.
      if (reply.limit === 'person') throw wait('company-mail-limit', until);
      if (reply.limit || until - now <= 60 * minute) await store.holdRoute(route, until, 'company-mail-limit');
      else await store.countLongLimit(route, until, 'company-mail-limit');
      throw wait('company-mail-limit', until);
    }
    if (reply.status === 401) {
      await Promise.all((['outside', 'list'] as const).map(each => store.holdRoute(each, now + 15 * minute, 'company-mail-key')));
      throw wait('company-mail-key', now + 15 * minute);
    }
    if (reply.code === 'business_mail_recipient_opted_out') throw left();
    if (reply.code === 'business_mail_recipient_forbidden' && reply.reason === 'outside_mail_off') {
      await store.saveSwitch('off', now);
      throw wait('company-mail-off', now + 15 * minute);
    }
    // Only the people a move carried in are paused; confirmed subscribers still get theirs.
    if (reply.code === 'business_mail_carried_suspended') throw wait('company-mail-carried', now + 6 * 60 * minute);
    if (reply.status === 409) {
      await store.holdRoute(route, now + 15 * minute, 'company-mail-domain');
      throw wait('company-mail-domain', now + 15 * minute);
    }
    throw refuse(reply.code ?? `relay_status_${reply.status}`, reply.status === 413 ? 'This email is larger than Run Edit Run’s relay accepts.' : 'Run Edit Run’s relay refused this email.');
  }

  async function accepted(route: CompanyMailRoute, request: DeliveryRequest, messageId: string | undefined): Promise<ProviderHandoff> {
    const now = Date.now();
    await store.acceptSend(request.recipientStepId, messageId, now);
    await store.clearHold(route);
    return { providerMessageId: messageId ?? '', disposition: 'accepted', providerAcceptedAt: new Date(now) };
  }

  /** An earlier attempt may have been taken. The same key on the same route is the only request allowed to follow it. */
  async function repeat(request: DeliveryRequest, sent: Pick<SendRecord, 'route' | 'messageKey'>): Promise<ProviderHandoff> {
    const answer = await attempt(sent.route, request, sent.messageKey);
    if (answer.kind === 'accepted') return accepted(sent.route, request, answer.messageId);
    if (answer.kind === 'refused') {
      logRelayRefusal(sent.route === 'list' ? 'subscribers/send' : 'mail', answer.reply, 'A repeat was refused; the first attempt’s outcome stays unknown.');
      if (answer.reply.code === 'business_mail_recipient_opted_out') throw left();
      if (answer.reply.status === 429) await store.holdRoute(sent.route, Date.now() + Math.min(3600, answer.reply.retryAfterSeconds ?? 3600) * 1000, 'company-mail-limit');
    }
    throw new Error('company_mail_outcome_unknown');
  }

  async function sendCampaign(request: DeliveryRequest): Promise<ProviderHandoff> {
    const earlier = await store.send(request.recipientStepId);
    if (earlier) {
      const held = await store.hold(earlier.route, Date.now());
      if (held) throw wait(held.reason as CompanyMailWait, held.until);
      await store.beginSend(request.recipientStepId, request.to, earlier.route, earlier.messageKey, Date.now());
      return repeat(request, earlier);
    }
    if (!await before(() => state.giveOptOuts())) throw wait('company-mail-opt-outs', Date.now() + 5_000);
    let route = await chooseRoute(request);
    const messageKey = await store.messageKey(request.recipientStepId);
    for (;;) {
      await assertOpen(route);
      await store.beginSend(request.recipientStepId, request.to, route, messageKey, Date.now());
      const answer = await attempt(route, request, messageKey);
      if (answer.kind === 'accepted') return accepted(route, request, answer.messageId);
      if (answer.kind === 'unknown') {
        logRelayRefusal(route === 'list' ? 'subscribers/send' : 'mail', {}, `${answer.cause}; asked again once with the same key`);
        return repeat(request, { route, messageKey });
      }
      await store.forgetSend(request.recipientStepId);
      if (route === 'list' && answer.reply.code === 'business_mail_subscriber_not_confirmed') {
        // They left the list between the read and the send, or it never held them.
        if (await before(() => relay.subscriberState(request.to)) === 'unsubscribed') throw left();
        await store.saveSubscriber(request.to, false, Date.now());
        route = 'outside';
        continue;
      }
      return refused(route, answer.reply);
    }
  }

  /** A test to the owner or team is the relay's ordinary direct mail. Anyone else needs the owner's switch. */
  async function sendTest(request: DeliveryRequest): Promise<ProviderHandoff> {
    if (!await before(() => state.giveOptOuts())) throw wait('company-mail-opt-outs', Date.now() + 5_000);
    const answer = await attempt('outside', request, request.idempotencyKey);
    if (answer.kind === 'accepted') return { providerMessageId: answer.messageId ?? '', disposition: 'accepted', providerAcceptedAt: new Date() };
    if (answer.kind === 'unknown') throw new Error('company_mail_outcome_unknown');
    return refused('outside', answer.reply);
  }

  return {
    async capabilities() {
      return { configured: true, provider: 'rer', canSendMarketing: true, effectiveDeduplication: true, effectiveReconciliation: true,
        deduplicationWindowMs: keyLifetimeMs, reconciliationWindowMs: keyLifetimeMs,
        detail: 'Run Edit Run sends newsletters and campaigns as your company’s own domain, with the footer and unsubscribe link.' };
    },
    inspectSender: createRelayInspection(config, database, state),
    async validateSender() { return { ready: true, detail: 'Run Edit Run chooses the From address on your company’s domain.' }; },
    /** Any answer, a refusal included, means the relay is there. */
    async probeHealth() {
      const observedAt = new Date();
      try { await state.ask([]); } catch (error) {
        if (!(error instanceof RelayCallError) || error.status >= 500) return { reachable: false, code: 'relay-unreachable', observedAt, evidence: 'outside/status' };
      }
      return { reachable: true, code: 'relay-answered', observedAt, evidence: 'outside/status' };
    },
    async send(request: DeliveryRequest) {
      if (request.content.test) return sendTest(request);
      if (request.purpose === 'marketing') return sendCampaign(request);
      throw refuse('managed_mail_purpose_unsupported', 'Run Edit Run mail in Mango carries sign-in, subscription confirmations, newsletters and campaigns.');
    },
  } satisfies Partial<SenderAdapter>;
}
export type CompanyMail = ReturnType<typeof createCompanyMail>;
