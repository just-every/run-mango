import { ProviderTransportError } from '@/core/shared/platform';

// Distinguish an observed withdrawal from an arbitrary relay error code.
export class RelayUnsubscribed extends ProviderTransportError {
  constructor() {
    super({outcome:'known-not-accepted', permanent:true, code:'relay_unsubscribed', detail:'Relay list opt-out observed.'});
  }
}

/** RER's relay subscriber calls (platform business.md "Mail to a tool's subscribers"). A Business tool's relay key mails
 * only the Business owner through MAIL_RELAY_URL; a visitor is mailed only through these calls: `confirm` has the relay
 * send ONE confirmation in its own words with its own link, and `status` reports list membership only. It cannot prove a click on a particular request. */
export type RelaySubscriberConfig = { apiKey: string; relayUrl: string };
export type RelaySubscriberState = 'none' | 'pending' | 'confirmed' | 'unsubscribed';
export type RelayAnswer = { status: number; code?: string; state?: RelaySubscriberState; retryAfterSeconds?: number };

/** Mango's one relay list. The relay keeps a list per tool; every Mango confirmation asks for this one. */
export const relaySubscriberList = 'newsletter';
const codePattern = /^[a-z0-9_]{1,80}$/;
const states = new Set<RelaySubscriberState>(['none', 'pending', 'confirmed', 'unsubscribed']);

async function call(config: RelaySubscriberConfig, path: 'confirm' | 'status', body: Record<string, string>): Promise<RelayAnswer> {
  // Workers supports manual redirects, which never forwards the relay credential to a redirect target.
  const response = await fetch(new URL(`/api/managed-mail/subscribers/${path}`, config.relayUrl), {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  // Only the relay's fixed code and state are read; never echo its other text, which may name the address.
  const read = await response.json().catch(() => null) as { code?: unknown; state?: unknown; list?: unknown } | null;
  const code = typeof read?.code === 'string' && codePattern.test(read.code) ? read.code : undefined;
  const state = read?.list === relaySubscriberList && typeof read.state === 'string' && states.has(read.state as RelaySubscriberState) ? read.state as RelaySubscriberState : undefined;
  const seconds = Number(response.headers.get('retry-after'));
  return { status: response.status, code, state, ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterSeconds: seconds } : {}) };
}

export function relaySubscriberStatus(config: RelaySubscriberConfig, email: string) {
  return call(config, 'status', { email, list: relaySubscriberList });
}

export function requestRelayConfirmation(config: RelaySubscriberConfig, email: string, check: { turnstileToken: string; remoteIp?: string }) {
  return call(config, 'confirm', { email, list: relaySubscriberList, turnstileToken: check.turnstileToken, ...(check.remoteIp ? { remoteIp: check.remoteIp } : {}) });
}

/** One log line per relay refusal: the route, status and the relay's fixed code, never the address, token or key. */
export function logRelayRefusal(route: string, answer: { status?: number; code?: string }, cause: string) {
  console.error(JSON.stringify({ event: 'mango.relay_mail_refused', route, status: answer.status ?? null, code: answer.code ?? null, cause }));
}
