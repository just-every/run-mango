import { mailableAddress } from '@/core/features/audience/import-address';
import { stopAddress } from '@/core/features/company-stops/company-stops';
import { relaySubscriberList, relaySubscriberStatus, type RelaySubscriberConfig } from './rer-subscribers';

/** Newsletters and campaigns through RER's relay with a Business tool's key (platform mail-relay.md, "Mail to people
 * outside the company" and "Subscribers"). Only the relay's fixed codes and fields are read, never its other text. */
export type CompanyMailRoute = 'outside' | 'list';
export type RelayOutcome = 'accepted' | 'handed_on' | 'refused' | 'unconfirmed';
export type RelayMessage = { to: string; subject: string; text: string; html?: string; messageKey: string; replyTo?: string;
  /** The reader's one-click link as `<https:…>`. Without it the relay takes a mail for a sign-in or receipt. */
  listUnsubscribe?: string };
export type RelayReply = { status: number; code?: string; reason?: string; messageId?: string; retryAfterSeconds?: number;
  /** Whose limit a 429 was; an older relay does not say. */
  limit?: string; replyToIgnored?: boolean };
export type OutsideStatus = { outside: 'on' | 'off'; optedOut: string[];
  /** When each last said stop, where the relay has a time. */
  optedOutAt: Record<string, number>; sends: Array<{ messageId: string; outcome: RelayOutcome; reason?: string }> };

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
  const response = await fetch(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
    headers: { Authorization: `Bearer ${config.apiKey}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const read = await response.json().catch(() => null) as Record<string, unknown> | null;
  const seconds = Number(response.headers.get('retry-after'));
  return { status: response.status, body: read, code: word(read?.code), reason: word(read?.reason),
    ...(Number.isFinite(seconds) && seconds > 0 ? { retryAfterSeconds: seconds } : {}) };
}
const spelling = (email: unknown) => stopAddress(email) ?? email;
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
      // Mango can hold an address in several spellings. The relay is asked in the one all tools share, and read in it.
      const asked = new Map<unknown, string[]>(), sent = new Set(messageIds);
      for (const email of emails) asked.set(spelling(email), [...asked.get(spelling(email)) ?? [], email]);
      const ours = (theirs: unknown) => asked.get(spelling(theirs)) ?? [];
      const body = await call('outside/status', { ...(emails.length ? { emails: [...asked.keys()] } : {}), ...(messageIds.length ? { messageIds } : {}) });
      // An answer that does not say who opted out, or names somebody Mango cannot match, never means that nobody did.
      if (body.outside !== 'on' && body.outside !== 'off' || emails.length && !(Array.isArray(body.opted_out) && body.opted_out.every(theirs => ours(theirs).length))) throw new RelayCallError(200, undefined);
      return { outside: body.outside,
        optedOut: Array.isArray(body.opted_out) ? body.opted_out.flatMap(ours) : [],
        optedOutAt: Object.fromEntries(Array.isArray(body.opt_outs) ? body.opt_outs.flatMap(item => Number.isFinite(Date.parse(item?.at)) ? ours(item.email).map(email => [email, Date.parse(item.at)]) : []) : []),
        sends: Array.isArray(body.sends) ? body.sends.flatMap(item => sent.has(item?.sendId ?? item?.messageId) && outcomes.includes(item?.outcome)
          ? [{ messageId: (item.sendId ?? item.messageId) as string, outcome: item.outcome as RelayOutcome, ...(word(item.reason) ? { reason: word(item.reason) } : {}) }] : []) : [] };
    },
    /** People who told Mango to stop, and when, so a stop given late ends nothing they agreed to since. Works while the switch is off. */
    async giveOptOuts(stops: Array<{ email: string; at: number }>) {
      await call('outside/opt-outs', { opt_outs: stops.map(({ email, at }) => ({ email: spelling(email), at: new Date(at).toISOString() })) });
    },
    /** An address the relay's list cannot hold (a +tag) is not a subscriber of it. */
    async subscriberState(email: string) {
      const answer = await relaySubscriberStatus(config, email);
      if (answer.status === 200 && answer.state) return answer.state;
      if (answer.code === 'subscriber_email_invalid') return 'none' as const;
      throw new RelayCallError(answer.status, answer.code, answer.retryAfterSeconds);
    },
    /** Throws only when no answer arrived, which leaves the outcome unknown. */
    async send(route: CompanyMailRoute, message: RelayMessage): Promise<RelayReply> {
      const { to, subject, text, html, messageKey, replyTo, listUnsubscribe } = message;
      const content = { to: mailableAddress(to), subject, text, ...(html ? { html } : {}), messageKey, ...(replyTo ? { replyTo } : {}) };
      const answer = route === 'list' ? await post(config, door(config, 'subscribers/send'), { ...content, list: relaySubscriberList })
        // The subscriber route is newsletter mail by its own rules. This address also carries sign-in mail, so it is told.
        : await post(config, new URL(config.relayUrl), { ...content, ...(listUnsubscribe ? { listUnsubscribe, listUnsubscribePost: true } : {}) });
      return { status: answer.status, code: answer.code, reason: answer.reason,
        // Everyone on the list shares one messageId per key, so a list mail is known by its sendId.
        messageId: messageIdentity(route === 'list' ? answer.body?.sendId : answer.body?.messageId), limit: word(answer.body?.limit), replyToIgnored: answer.body?.replyToIgnored === true,
        ...(answer.retryAfterSeconds ? { retryAfterSeconds: answer.retryAfterSeconds } : {}) };
    },
  };
}
export type RelayClient = ReturnType<typeof createRelayClient>;
