// @ts-expect-error Base mail ships runtime-validated portable ESM.
import { createMailSender } from '@/vendor/base/mail/index.mjs';
import { ProviderTransportError, type AppConfig, type SenderAdapter } from '@/core/shared/platform';
import type { CompanyMail } from '@/core/features/company-mail/sender';
import { unavailableInspection } from '@/core/features/sender-verification/service';
import { mailableAddress } from '@/core/features/audience/import-address';
import { refusedInput } from './mail-input';
import { logRelayRefusal, relaySubscriberStatus, requestRelayConfirmation, type RelayAnswer } from './rer-subscribers';

/** The owner-actionable causes the relay names (platform business.md); any other answer keeps the route's own words. */
function relayCause(answer: RelayAnswer, otherwise: string) {
  if (answer.code === 'business_mail_subscribers_domain_unproved') return 'The relay mails visitors only after the owner proves the Business\'s domain by DNS or Cloudflare (Business page).';
  if (answer.status === 401) return 'The relay refused MAIL_API_KEY as invalid or revoked; ask mail.sender again and redeploy with its answer.';
  if (answer.code === 'subscriber_check_pass_refused') return 'The relay no longer took the visitor\'s check (more than 10 minutes old, or asked for with another key).';
  return otherwise;
}

/** RER owns the transactional sender. With a Business tool's key, `companyMail` also carries newsletters and campaigns. */
export function createRerAdapter(config: Pick<AppConfig, 'mailProviderApiKey' | 'mailRelayUrl' | 'mailAuthFrom' | 'authMail'>, companyMail?: CompanyMail): SenderAdapter {
  const detail = 'Managed mail sends sign-in and subscription confirmations. Newsletter sending needs a provider with verified business sender, unsubscribe headers and delivery evidence.';
  const relay = { apiKey: config.mailProviderApiKey, relayUrl: config.mailRelayUrl! };
  const refuse = (route: string, answer: Partial<RelayAnswer>, code: string, cause: string, permanent = true): never => {
    logRelayRefusal(route, answer, cause);
    throw new ProviderTransportError({ outcome: 'known-not-accepted', permanent, code, detail: cause,
      ...(answer.retryAfterSeconds ? { retryAfterSeconds: answer.retryAfterSeconds } : {}) });
  };
  // An unanswered status read sent nothing, so it is a refusal. An unanswered confirm may have mailed the visitor: its raw
  // error is an uncertain outcome, which the signup keeps pending with a read-back row.
  const reach = async (route: 'subscribers/status' | 'subscribers/confirm', request: () => Promise<RelayAnswer>) => {
    try { return await request(); }
    catch (error) {
      const cause = `transport ${error instanceof Error ? error.name : typeof error}`;
      if (route === 'subscribers/status') return refuse(route, {}, 'relay_unreachable', `The relay did not answer (${cause}).`, false);
      logRelayRefusal(route, {}, `${cause}; the outcome is unknown, so the request stays pending and is read back`);
      throw error;
    }
  };
  /** A Business tool's relay key (mail.sender gave MAIL_SUBSCRIBE_SITE_KEY) mails a visitor only through the relay's
   * subscriber route: the relay sends its own confirmation and link, and the Cron reads back whether it was confirmed. */
  async function requestSubscriberConfirmation(request: Parameters<SenderAdapter['send']>[0]) {
    if (!request.subscriberCheck) return refuse('subscribers/confirm', {}, 'relay_subscriber_check_missing',
      'The relay confirms only a request from the visitor\'s own signup form that passed its check; this confirmation did not come from one.');
    const before = await reach('subscribers/status', () => relaySubscriberStatus(relay, request.to));
    if (before.status !== 200 || !before.state) return refuse('subscribers/status', before, before.code ?? `relay_status_${before.status}`,
      relayCause(before, 'The relay did not answer the subscriber status check.'), before.status === 429 || before.status >= 500);
    // A row already confirmed gets no new mail from the relay, so a fresh confirmation cannot be proved for it.
    if (before.state === 'confirmed') return refuse('subscribers/status', before, 'relay_subscriber_already_confirmed',
      'The relay already lists this address as confirmed and sends it no new confirmation, so Mango cannot record a fresh one.');
    const answer = await reach('subscribers/confirm', () => requestRelayConfirmation(relay, request.to, request.subscriberCheck!));
    // The relay stores and mails only after its own checks pass, so a 5xx carrying its code (subscriber_check_unavailable)
    // mailed nothing and is a refusal. A codeless 5xx can be an edge page after the relay mailed (a 502 or 504): like no
    // answer, its outcome is unknown.
    if (answer.status >= 500 && !answer.code) {
      logRelayRefusal('subscribers/confirm', answer, 'The relay answered a server error; the outcome is unknown, so the request stays pending and is read back.');
      throw new Error(`relay_confirm_uncertain_${answer.status}`);
    }
    if (answer.status !== 202) return refuse('subscribers/confirm', answer, answer.code ?? `relay_status_${answer.status}`,
      relayCause(answer, 'The relay refused the confirmation request.'), answer.status === 429 || answer.status >= 500);
    return { providerMessageId: '', disposition: 'accepted' as const, providerAcceptedAt: new Date(), route: 'relay-subscriber' as const };
  }

  return {
    channel: 'email',
    async capabilities() {
      return { configured: true, provider: 'rer', canSendMarketing: false,
        effectiveDeduplication: false, effectiveReconciliation: false,
        deduplicationWindowMs: 0, reconciliationWindowMs: 0, detail };
    },
    async inspectSender() { return unavailableInspection('managed-newsletter-verification-unavailable'); },
    async validateSender() { return { ready: false, detail }; },
    ...companyMail,
    async send(request) {
      if (request.purpose !== 'consent-confirmation' && companyMail) return companyMail.send(request);
      if (request.purpose !== 'consent-confirmation') throw new ProviderTransportError({
        outcome: 'known-not-accepted', permanent: true, code: 'managed_newsletter_unavailable', detail,
      });
      if (config.authMail?.subscribeSiteKey) return requestSubscriberConfirmation(request);
      let retryAfterSeconds: number | undefined, asked = false;
      const mail = createMailSender({ provider: 'rer', mode: 'production', apiKey: config.mailProviderApiKey, relayUrl: config.mailRelayUrl }, {
        fetch: async (url: string, init: RequestInit) => {
          asked = true;
          // Workers supports manual redirects, which never forwards the relay
          // credential to a redirect target. Base refuses the resulting 3xx.
          const response = await fetch(url, {...init, redirect: 'manual'});
          const seconds = Number(response.headers.get('retry-after'));
          if (response.status === 429 && Number.isFinite(seconds) && seconds > 0) retryAfterSeconds = seconds;
          return response;
        },
      });
      const result = await mail.send({ deliveryId: request.idempotencyKey, from: config.mailAuthFrom,
        to: [mailableAddress(request.to)], subject: request.content.subject ?? '', text: request.content.text,
        ...(request.content.html ? { html: request.content.html } : {}),
      }).catch(refusedInput(() => asked));
      if (result.status === 'rejected' || result.status === 'rate_limited') logRelayRefusal('send', { code: result.code ?? undefined },
        result.status === 'rejected' ? 'The relay refused a confirmation sent through MAIL_RELAY_URL. A Business tool\'s relay key mails only the owner there; deploy mail.sender\'s MAIL_SUBSCRIBE_SITE_KEY so visitors are confirmed through the relay\'s subscriber route.' : 'The relay rate-limited a confirmation.');
      if (result.status === 'rejected' || result.status === 'rate_limited') throw new ProviderTransportError({
        outcome: 'known-not-accepted', permanent: result.status === 'rejected', code: result.code,
        detail: 'RER mail could not send this email. Check the Managed mail connection in RER.', retryAfterSeconds,
      });
      return { providerMessageId: result.providerMessageId ?? '',
        disposition: result.status === 'accepted' ? 'accepted' : 'handoff-unknown',
        ...(result.status === 'accepted' ? { providerAcceptedAt: new Date() } : {}),
      };
    },
    async reconcile() { return { facts: [], exhausted: true }; },
    async verifyWebhook() { throw new Error('RER mail does not provide delivery webhooks.'); },
  };
}
