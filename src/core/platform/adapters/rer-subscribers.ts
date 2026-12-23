import { mailableAddress } from '@/core/features/audience/import-address';

/** RER's relay subscriber calls (platform business.md "Mail to a tool's subscribers"). A Business tool's relay key mails
 * only the Business owner through MAIL_RELAY_URL; a visitor is mailed only through these calls: `check` verifies the
 * visitor's Turnstile token and the relay's limits and answers a pass, `confirm` has the relay send ONE confirmation in
 * its own words with its own link for that pass, and `status` reports whether the visitor pressed Confirm. */
export type RelaySubscriberConfig = { apiKey: string; relayUrl: string };
export type RelaySubscriberState = 'none' | 'pending' | 'confirmed' | 'unsubscribed';
export type RelayAnswer = { status: number; code?: string; state?: RelaySubscriberState; pass?: string; retryAfterSeconds?: number };

/** Mango's one relay list. The relay keeps a list per tool; every Mango confirmation asks for this one. */
export const relaySubscriberList = 'newsletter';
const codePattern = /^[a-z0-9_]{1,80}$/;
const states = new Set<RelaySubscriberState>(['none', 'pending', 'confirmed', 'unsubscribed']);

// A Worker keeps work running for 30 seconds after its answer: status and confirm fit in it together.
const timeoutMs = { check: 10_000, status: 8_000, confirm: 12_000 };

async function call(config: RelaySubscriberConfig, path: 'check' | 'confirm' | 'status', body: Record<string, string>): Promise<RelayAnswer> {
  // Workers supports manual redirects, which never forwards the relay credential to a redirect target.
  const response = await fetch(new URL(`/api/managed-mail/subscribers/${path}`, config.relayUrl), {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs[path]),
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  // Only the relay's fixed code, state and pass are read; never echo its other text, which may name the address.
  const read = await response.json().catch(() => null) as { code?: unknown; state?: unknown; checked?: unknown; check?: unknown } | null;
  const code = typeof read?.code === 'string' && codePattern.test(read.code) ? read.code : undefined;
  const state = typeof read?.state === 'string' && states.has(read.state as RelaySubscriberState) ? read.state as RelaySubscriberState : undefined;
  const pass = path === 'check' && response.status === 200 && read?.checked === true && typeof read.check === 'string' && read.check && read.check.length <= 512 ? read.check : undefined;
  const seconds = Number(response.headers.get('retry-after'));
  return { status: response.status, code, state, ...(pass ? { pass } : {}), ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterSeconds: seconds } : {}) };
}

export function relaySubscriberStatus(config: RelaySubscriberConfig, email: string) {
  return call(config, 'status', { email: mailableAddress(email), list: relaySubscriberList });
}

/** Every visitor's first call, before Mango reads its own list. It mails and stores nothing. */
export function checkRelaySubscriber(config: RelaySubscriberConfig, email: string, visitor: { turnstileToken: string; remoteIp?: string }) {
  return call(config, 'check', { email: mailableAddress(email), list: relaySubscriberList, turnstileToken: visitor.turnstileToken, ...(visitor.remoteIp ? { remoteIp: visitor.remoteIp } : {}) });
}

/** The pass stands for the visitor's check, so the token is never sent twice. The relay mails once per pass. */
export function requestRelayConfirmation(config: RelaySubscriberConfig, email: string, check: { pass: string }) {
  return call(config, 'confirm', { email: mailableAddress(email), list: relaySubscriberList, check: check.pass });
}

/** One log line per relay refusal: the route, status and the relay's fixed code, never the address, token, pass or key. */
export function logRelayRefusal(route: string, answer: { status?: number; code?: string }, cause: string) {
  console.error(JSON.stringify({ event: 'mango.relay_mail_refused', route, status: answer.status ?? null, code: answer.code ?? null, cause }));
}
