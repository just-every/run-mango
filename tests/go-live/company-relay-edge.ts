import type {IncomingMessage, ServerResponse} from 'node:http';

type Outcome = {outcome: 'accepted' | 'handed_on' | 'refused' | 'unconfirmed'; reason?: string};
export type RelayMail = {route: 'outside' | 'list'; to: string; messageKey: string; messageId: string; body: Record<string, any>};

/** The relay as a Business tool's key meets it (platform mail-relay.md, "Mail to people outside the company" and
 * "Subscribers"): the owner's switch, one key per person, opt-outs, limits and replies that never arrive. */
export function companyRelay(subscribers: Map<string, string>, team = ['owner@example.test', 'tester@example.test']) {
  const relay = {
    outside: 'off' as 'on' | 'off', optedOut: new Set<string>(),
    /** An opt-out ends outside mail for good and every list until the person confirms that list again. Giving the same
     * address twice is a new stop. */
    leave(email: string) {
      relay.optedOut.add(email);
      for (const key of subscribers.keys()) if (key.endsWith(`:${email}`)) subscribers.set(key, 'unsubscribed');
    },
    /** Every send request, then each message the relay took. One person's repeat adds a request and no message. */
    requests: [] as {route: string; to: string; messageKey: string; status: number | 'lost'}[], mail: [] as RelayMail[],
    /** Order matters: Mango's own opt-outs must arrive before its first send. */
    calls: [] as {path: string; body: Record<string, any>}[],
    /** After this many more new outside messages the relay answers 429 until it is lifted. The list has its own pace. */
    room: Infinity, retryAfter: 1800,
    /** The owner stopped the Business, or the key was replaced. */
    stopped: false,
    /** How many replies to lose for a person, after the relay has taken the message. */
    lose: new Map<string, number>(), outcomes: new Map<string, Outcome>(),
    handle,
  };
  const answer = (response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
    response.writeHead(status, {'Content-Type': 'application/json', ...headers}); response.end(JSON.stringify(value));
  };
  async function handle(path: string, body: Record<string, any>, request: IncomingMessage, response: ServerResponse) {
    const list = path === '/api/managed-mail/subscribers/send';
    if (relay.stopped || request.headers.authorization !== 'Bearer managed-relay-test-key') return answer(response, 401, {code: 'managed_mail_key_invalid'});
    relay.calls.push({path, body});
    if (path === '/api/managed-mail/outside/opt-outs') {
      if (!Array.isArray(body.emails) || !body.emails.length || body.emails.length > 1000) return answer(response, 400, {code: 'managed_mail_message_invalid'});
      body.emails.forEach(relay.leave);
      return answer(response, 200, {opted_out: body.emails.length, invalid: []});
    }
    if (path === '/api/managed-mail/outside/status') {
      const emails = body.emails ?? [], messageIds = body.messageIds ?? [];
      if (emails.length > 1000 || messageIds.length > 100) return answer(response, 400, {code: 'managed_mail_message_invalid'});
      // Only outside mail is reported here; a list send's id is unknown to this call.
      return answer(response, 200, {outside: relay.outside, opted_out: emails.filter((email: string) => relay.optedOut.has(email)), invalid: [],
        sends: messageIds.flatMap((id: string) => relay.mail.some(mail => mail.route === 'outside' && mail.messageId === id)
          ? [{messageId: id, ...(relay.outcomes.get(id) ?? {outcome: 'accepted'})}] : [])});
    }
    const {to, messageKey} = body, route = list ? 'list' as const : 'outside' as const;
    const note = (status: number | 'lost') => { if (!team.includes(to)) relay.requests.push({route, to, messageKey, status}); };
    const refuse = (status: number, value: unknown, headers?: Record<string, string>) => { note(status); answer(response, status, value, headers); };
    if (!to || !body.subject || !body.text || body.subject.length > 200 || !/^[A-Za-z0-9._:-]{1,200}$/.test(messageKey ?? '')) return refuse(400, {code: 'managed_mail_message_invalid'});
    if (!team.includes(to)) {
      if (list && subscribers.get(`${body.list}:${to}`) !== 'confirmed') return refuse(403, {code: 'business_mail_subscriber_not_confirmed'});
      if (!list && relay.outside === 'off') return refuse(403, {code: 'business_mail_recipient_forbidden', reason: 'outside_mail_off'});
      if (!list && relay.optedOut.has(to)) return refuse(403, {code: 'business_mail_recipient_opted_out'});
    }
    let mail = relay.mail.find(item => item.route === route && item.to === to && item.messageKey === messageKey);
    if (!mail) {
      if (!list && relay.room <= 0) return refuse(429, {code: 'managed_mail_limited'}, {'Retry-After': String(relay.retryAfter)});
      if (!list) relay.room--;
      // Everyone on a list shares one id per key; outside mail has its own.
      const messageId = list ? `list_${messageKey}` : `out_${relay.mail.length + 1}`;
      relay.mail.push(mail = {route, to, messageKey, messageId, body});
    }
    const lost = relay.lose.get(to) ?? 0;
    if (lost > 0) { relay.lose.set(to, lost - 1); note('lost'); response.destroy(); return; }
    note(202);
    answer(response, 202, {messageId: mail.messageId});
  }
  return relay;
}
export type CompanyRelay = ReturnType<typeof companyRelay>;
