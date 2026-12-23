import type {IncomingMessage, ServerResponse} from 'node:http';

type Outcome = {outcome: 'accepted' | 'handed_on' | 'refused' | 'unconfirmed'; reason?: string};
/** `sendId` names one person's mail. On a list everyone shares the messageId of one key. */
export type RelayMail = {route: 'outside' | 'list'; to: string; messageKey: string; messageId: string; sendId: string; body: Record<string, any>};

/** The relay as a Business tool's key meets it (platform mail-relay.md, "Mail to people outside the company" and
 * "Subscribers"): the owner's switch, message keys, opt-outs, limits and replies that never arrive. */
export function companyRelay(subscribers: Map<string, string>, team = ['owner@example.test', 'tester@example.test']) {
  const relay = {
    outside: 'off' as 'on' | 'off',
    /** The installation's own clock, which the journey moves. */
    now: Date.now(),
    /** Who said stop, with the time the relay heard it, or null where it has none. */
    optedOut: new Map<string, number | null>(),
    /** An opt-out ends outside mail for good and every list until the person confirms that list again. The same or an
     * earlier time changes nothing. */
    leave(email: string, at: number | null = relay.now) {
      if (at !== null && (relay.optedOut.get(email) ?? -1) >= at) return;
      relay.optedOut.set(email, at);
      for (const key of subscribers.keys()) if (key.endsWith(`:${email}`)) subscribers.set(key, 'unsubscribed');
    },
    /** Every send request, then each message the relay took. */
    requests: [] as {route: string; to: string; messageKey: string; status: number | 'lost'}[], mail: [] as RelayMail[],
    /** Order matters: people's opt-outs must arrive before Mango's first send. */
    calls: [] as {path: string; body: Record<string, any>}[],
    /** Everyone Mango has given as stopped so far. */
    given(): string[] { return relay.calls.filter(call => call.path.endsWith('opt-outs')).flatMap(call => call.body.opt_outs.map((stop: {email: string}) => stop.email)); },
    /** After this many more new outside messages the relay answers 429 until it is lifted. The list has its own pace. */
    room: Infinity, retryAfter: 1800,
    /** The saved reply address is not one of the company's own. */
    replyForbidden: false,
    /** The owner stopped the Business, or the key was replaced. */
    stopped: false,
    /** How many replies to lose for a person, after the relay has taken the message. */
    lose: new Map<string, number>(),
    /** What became of a mail, by the id its status is asked with: messageId outside, sendId on a list. */
    outcomes: new Map<string, Outcome>(),
    handle,
  };
  const statusId = (mail: RelayMail) => mail.route === 'list' ? mail.sendId : mail.messageId;
  const answer = (response: ServerResponse, status: number, value: unknown, headers: Record<string, string> = {}) => {
    response.writeHead(status, {'Content-Type': 'application/json', ...headers}); response.end(JSON.stringify(value));
  };
  async function handle(path: string, body: Record<string, any>, request: IncomingMessage, response: ServerResponse) {
    const list = path === '/api/managed-mail/subscribers/send';
    if (relay.stopped || request.headers.authorization !== 'Bearer managed-relay-test-key') return answer(response, 401, {code: 'managed_mail_key_invalid'});
    relay.calls.push({path, body});
    if (path === '/api/managed-mail/outside/opt-outs') {
      const stops = body.opt_outs as {email: string; at: string}[];
      if (!Array.isArray(stops) || !stops.length || stops.length > 1000 || !stops.every(stop => stop.email && !Number.isNaN(Date.parse(stop.at)))) return answer(response, 400, {code: 'managed_mail_message_invalid'});
      stops.forEach(stop => relay.leave(stop.email, Date.parse(stop.at)));
      return answer(response, 200, {opted_out: stops.length, invalid: []});
    }
    if (path === '/api/managed-mail/outside/status') {
      const emails = body.emails ?? [], messageIds = body.messageIds ?? [];
      if (emails.length > 1000 || messageIds.length > 100) return answer(response, 400, {code: 'managed_mail_message_invalid'});
      const stopped: string[] = emails.filter((email: string) => relay.optedOut.has(email));
      return answer(response, 200, {outside: relay.outside, opted_out: stopped, invalid: [],
        opt_outs: stopped.map(email => { const at = relay.optedOut.get(email); return {email, at: at == null ? null : new Date(at).toISOString()}; }),
        sends: relay.mail.filter(mail => messageIds.includes(statusId(mail))).map(mail => ({messageId: mail.messageId,
          ...(mail.route === 'list' ? {sendId: mail.sendId} : {}), ...(relay.outcomes.get(statusId(mail)) ?? {outcome: 'accepted'})}))});
    }
    const {to, messageKey} = body, route = list ? 'list' as const : 'outside' as const;
    const note = (status: number | 'lost') => { if (!team.includes(to)) relay.requests.push({route, to, messageKey, status}); };
    const refuse = (status: number, value: unknown, headers?: Record<string, string>) => { note(status); answer(response, status, value, headers); };
    if (!to || !body.subject || !body.text || body.subject.length > 200 || !/^[A-Za-z0-9._:-]{1,200}$/.test(messageKey ?? '')) return refuse(400, {code: 'managed_mail_message_invalid'});
    if (!team.includes(to)) {
      if (list && subscribers.get(`${body.list}:${to}`) !== 'confirmed') return refuse(403, {code: 'business_mail_subscriber_not_confirmed'});
      if (!list && relay.outside === 'off') return refuse(403, {code: 'business_mail_recipient_forbidden', reason: 'outside_mail_off'});
      if (!list && relay.optedOut.has(to)) return refuse(403, {code: 'business_mail_recipient_opted_out'});
      if (!list && body.replyTo && relay.replyForbidden) return refuse(403, {code: 'business_mail_reply_address_forbidden'});
    }
    // A mail that was refused or ended unconfirmed frees its key, so the same key then sends a second mail.
    const kept = (mail: RelayMail) => !['refused', 'unconfirmed'].includes(relay.outcomes.get(statusId(mail))?.outcome ?? '');
    let mail = relay.mail.find(item => item.route === route && item.to === to && item.messageKey === messageKey && kept(item));
    if (!mail) {
      if (!list && relay.room <= 0) return refuse(429, {code: 'managed_mail_limited', limit: 'company', retry_after: relay.retryAfter}, {'Retry-After': String(relay.retryAfter)});
      if (!list) relay.room--;
      const next = relay.mail.length + 1;
      relay.mail.push(mail = {route, to, messageKey, messageId: list ? `list_${messageKey}` : `out_${next}`, sendId: `send_${next}`, body});
    }
    const lost = relay.lose.get(to) ?? 0;
    if (lost > 0) { relay.lose.set(to, lost - 1); note('lost'); response.destroy(); return; }
    note(202);
    answer(response, 202, {accepted: true, queued: true, messageId: mail.messageId, ...(list ? {sendId: mail.sendId} : {})});
  }
  return relay;
}
export type CompanyRelay = ReturnType<typeof companyRelay>;
