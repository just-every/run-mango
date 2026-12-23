import {senderDomain} from '@/core/features/lifecycle/provider-holds';
import { reserveTransport } from '@/core/features/lifecycle/transport-pacing';
import { boundPolicy } from '@/core/features/lifecycle/transport-policy';
import {ProviderDeferredError} from '@/core/shared/provider-deferred-error';
// @ts-expect-error Base mail ships portable ESM; its interface is validated at runtime.
import { createMailSender } from '@/vendor/base/mail/index.mjs';
import type { MailSender } from '@/vendor/base/operator-auth/index.mjs';
import type { AppConfig } from '@/core/shared/platform';
import type { Database } from '@/core/platform/db/client';
import { prepareAuthMailCost } from '@/core/features/auth/mail-cost';

export function createBaseMailSender(config: Pick<AppConfig, 'authMail' | 'mailOff' | 'mailProvider' | 'mailProviderApiKey' | 'mailRelayUrl' | 'emailHandoffsPerMinute' | 'deliveryPolicies'>, database: Pick<Database, '$client'>): MailSender {
  // Mail off: no sign-in mail leaves; Base records the refusal and the owner signs in with `rer signin`.
  if (config.mailOff) return { send: async () => ({ status: 'rejected', provider: 'none', providerMessageId: null, code: 'mail_off' }) };
  // Sign-in through RER's relay is its own transport. A paused platform mailer (a newsletter provider) is not its outage;
  // holds below stay scoped to the provider that sends.
  const ownTransport = !config.authMail;
  if (config.authMail) config = {...config, mailProvider: config.authMail.provider, mailProviderApiKey: config.authMail.apiKey, mailRelayUrl: config.authMail.relayUrl};
  let retryAfterSeconds = 0;
  const sender = createMailSender({ provider: config.mailProvider, mode: 'production', apiKey: config.mailProviderApiKey,
    ...(config.mailProvider === 'rer' ? { relayUrl: config.mailRelayUrl } : {}) }, {
    fetch: async (url: string, init: RequestInit) => {
      // Workers has no Request redirect='error'. Manual refuses to follow a
      // relay redirect too; Base classifies a 3xx as uncertain acceptance.
      const response = await fetch(url, config.mailProvider === 'rer' ? {...init, redirect: 'manual'} : init);
      if (response.status === 429) {
        const seconds = Number(response.headers.get('retry-after'));
        if (Number.isFinite(seconds) && seconds > 0) retryAfterSeconds = seconds;
      }
      return response;
    },
  });
  const provider = config.mailProvider;
  if (!provider) throw new Error('Mail provider is not configured.');
  const deliver = async (message: Parameters<MailSender['send']>[0] & { messageKey?: string }): ReturnType<MailSender['send']> => {
    // Base owns the token, authorization and envelope. Accounting never changes or retries its transport.
    const policy=await boundPolicy(config.deliveryPolicies?.[provider],config.mailProviderApiKey);
    if(config.deliveryPolicies?.[provider]&&!policy)throw new ProviderDeferredError(new Date(Date.now()+60000),'provider-policy-unavailable');
    const held=await database.$client.prepare("SELECT 1 FROM provider_holds WHERE provider=? AND held=1 AND (scope='account' OR scope=?)").bind(provider,`domain:${senderDomain(message.from)}`).first();
    const outage=ownTransport&&await database.$client.prepare("SELECT 1 FROM provider_outages WHERE channel='email' AND state='paused'").first();
    // Sign-in mail keeps its own lane: a queue of signup confirmations or campaign mail must not lock an operator out.
    // A limit the provider itself sets covers everything sent through the account, so there the lane stays shared.
    const shared=`${provider}:${policy?.account??'installation'}`,scope=policy?.providerPerMinute?shared:`${shared}:sign-in`;
    if(held||outage)throw new ProviderDeferredError(new Date(Date.now()+60000),held?'provider-hold':'provider-outage');
    const settlePacing = await reserveTransport(database,scope,Math.min(config.emailHandoffsPerMinute,policy?.providerPerMinute??config.emailHandoffsPerMinute));
    const settle = await prepareAuthMailCost(database, provider, message.deliveryId);
    let result: Awaited<ReturnType<MailSender['send']>>;
    // The Managed relay owns the envelope; Base auth's Auto-Submitted header is not a relay feature.
    const { deliveryId, from, to, subject, text, html, messageKey } = message;
    try { result = await sender.send(provider === 'rer'
      ? { deliveryId, from, to, subject, text, ...(html ? { html } : {}), ...(messageKey === undefined ? {} : { messageKey }) } : message); }
    catch (error) { await settle('unknown').catch(() => {}); throw error; }
    finally { await settlePacing(); }
    // Keep the provider receipt unchanged if enrichment fails: the durable prepared fact remains visible.
    await settle(result.status === 'accepted' ? 'accepted'
      : result.status === 'rejected' || result.status === 'rate_limited' ? 'rejected' : 'unknown').catch(() => {});
    if (provider === 'rer' && result.status === 'rate_limited' && retryAfterSeconds) {
      // Native auth revokes the refused link. A fresh request may retry after the provider's cooldown.
      await database.$client.prepare('UPDATE provider_pacing SET next_at=MAX(next_at,?) WHERE scope IN (?,?)')
        .bind(Date.now() + retryAfterSeconds * 1000, shared, scope).run();
    }
    return result;
  };
  return { async send(asked) {
    // Sign-in labels mail a person just asked for. This copy of modules/mail refuses the label, and the second attempt that
    // follows would take another place in the lane and leave a false cost record, so the label stops here.
    const { kind: _asked, ...message } = asked;
    // Base answers an unsent sign-in link with one uniform mail_unavailable. The cause goes to the Worker log: status,
    // error class and code only, never the address, the link or a provider's words. (Base operator-auth from rer
    // 0.2.153 logs this itself; when the vendored copy is refreshed past it, drop this log.)
    const token = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,63}$/.test(value) ? value : null;
    try {
      const result = await deliver(message);
      if (result.status !== 'accepted') console.error('Mail not accepted', JSON.stringify({provider, deliveryId: message.deliveryId, status: result.status, code: token(result.code)}));
      return result;
    } catch (error) {
      console.error('Mail not accepted', JSON.stringify({provider, deliveryId: message.deliveryId,
        error: error instanceof Error ? error.name : 'unknown', code: token((error as {code?: unknown})?.code)}));
      throw error;
    }
  } };
}
