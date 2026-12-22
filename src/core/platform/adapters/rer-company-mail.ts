import { relaySubscriberList, relaySubscriberStatus, type RelaySubscriberConfig } from './rer-subscribers';

/** Newsletters and campaigns through RER's relay with a Business tool's key (platform mail-relay.md, "Mail to people
 * outside the company" and "Subscribers"). Only the relay's fixed codes and fields are read, never its other text. */
export type CompanyMailRoute = 'outside' | 'list';
export type RelayOutcome = 'accepted' | 'handed_on' | 'refused' | 'unconfirmed';
export type RelayMessage = { to: string; subject: string; text: string; html?: string; messageKey: string; replyTo?: string };
export type RelayReply = { status: number; code?: string; reason?: string; messageId?: string; retryAfterSeconds?: number };
export type OutsideStatus = { outside: 'on' | 'off'; optedOut: string[]; sends: Array<{ messageId: string; outcome: RelayOutcome; reason?: string }> };

export const emailsPerCall = 1000, messagesPerCall = 100;
/** The relay's own bounds on one message. */
export const relayPartLimit = 65_536, relaySubjectLimit = 200;
const word = (value: unknown) => typeof value === 'string' && /^[a-z0-9_]{1,80}$/.test(value) ? value : undefined;
const messageIdentity = (value: unknown) => typeof value === 'string' && /^[\x21-\x7e]{1,300}$/.test(value) ? value : undefined;
const outcomes: readonly string[] = ['accepted', 'handed_on', 'refused', 'unconfirmed'];

/** The relay answered, but not with what the call needs. Nothing was sent. */
export class RelayCallError extends Error {
  constructor(readonly status: number, readonly code: string | undefined, readonly retryAfterSeconds?: number) {
    super(`relay_answered_${status}${code ? `_${code}` : ''}`);
  }
}

async function post(config: RelaySubscriberConfig, url: URL, body: unknown) {
  // Workers supports manual redirects, which never forwards the relay credential to a redirect target.
  const response = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const read = await response.json().catch(() => null) as Record<string, unknown> | null;
  const seconds = Number(response.headers.get('retry-after'));
  return { status: response.status, body: read, code: word(read?.code), reason: word(read?.reason),
    ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterSeconds: seconds } : {}) };
}
const door = (config: RelaySubscriberConfig, path: string) => new URL(`/api/managed-mail/${path}`, config.relayUrl);

export function createRelayClient(config: RelaySubscriberConfig) {
  async function call(path: string, body: unknown) {
    const answer = await post(config, door(config, path), body);
    if (answer.status !== 200 || !answer.body) throw new RelayCallError(answer.status, answer.code, answer.retryAfterSeconds);
    return answer.body;
  }
  return {
    /** The owner's switch, who opted out, and how accepted messages ended. */
    async outsideStatus(emails: string[] = [], messageIds: string[] = []): Promise<OutsideStatus> {
      const body = await call('outside/status', { ...(emails.length ? { emails } : {}), ...(messageIds.length ? { messageIds } : {}) });
      if (body.outside !== 'on' && body.outside !== 'off') throw new RelayCallError(200, undefined);
      const asked = new Set(emails), sent = new Set(messageIds);
      return { outside: body.outside,
        optedOut: Array.isArray(body.opted_out) ? body.opted_out.filter((email): email is string => asked.has(email as string)) : [],
        sends: Array.isArray(body.sends) ? body.sends.flatMap(item => sent.has(item?.messageId) && outcomes.includes(item?.outcome)
          ? [{ messageId: item.messageId as string, outcome: item.outcome as RelayOutcome, ...(word(item.reason) ? { reason: word(item.reason) } : {}) }] : []) : [] };
    },
    /** People who told Mango to stop. Works while the switch is off. */
    async giveOptOuts(emails: string[]) { await call('outside/opt-outs', { emails }); },
    /** An address the relay's list cannot hold (a +tag) is not a subscriber of it. */
    async subscriberState(email: string) {
      const answer = await relaySubscriberStatus(config, email);
      if (answer.status === 200 && answer.state) return answer.state;
      if (answer.code === 'subscriber_email_invalid') return 'none' as const;
      throw new RelayCallError(answer.status, answer.code, answer.retryAfterSeconds);
    },
    /** Throws only when no answer arrived, which leaves the outcome unknown. */
    async send(route: CompanyMailRoute, message: RelayMessage): Promise<RelayReply> {
      const { to, subject, text, html, messageKey, replyTo } = message;
      const content = { to, subject, text, ...(html ? { html } : {}), messageKey };
      const answer = route === 'list' ? await post(config, door(config, 'subscribers/send'), { ...content, list: relaySubscriberList })
        : await post(config, new URL(config.relayUrl), { ...content, ...(replyTo ? { replyTo } : {}) });
      return { status: answer.status, code: answer.code, reason: answer.reason, messageId: messageIdentity(answer.body?.messageId),
        ...(answer.retryAfterSeconds ? { retryAfterSeconds: answer.retryAfterSeconds } : {}) };
    },
  };
}
export type RelayClient = ReturnType<typeof createRelayClient>;
