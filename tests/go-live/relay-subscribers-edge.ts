import {randomBytes} from 'node:crypto';

type Call = {route: string; body: Record<string, any>; authorization: string; at: number};
type Reply = {status: number; body: Record<string, unknown>; headers?: Record<string, string>};

/** The relay's subscriber calls as a Business tool's key meets them (platform business.md): `check` verifies a visitor's
 * token once and answers a pass, `confirm` mails once per pass, and `status` reads the relay's own list. */
export function relaySubscribersEdge() {
  const used = new Set<string>(['spent-token']), passes = new Map<string, {key: string; mailed: boolean}>();
  const relay = {
    calls: [] as Call[], states: new Map<string, string>(),
    /** Every confirmation the relay mailed, by address. */
    mailed: [] as string[],
    /** Passes given, so that a journey can look for them where they must never appear. */
    given: () => [...passes.keys()],
    /** Checks left in this minute and signups left in this day. */
    minute: Infinity, day: Infinity,
    /** `silent`: Cloudflare does not answer the relay. `old`: a relay without the check call. */
    mode: 'ready' as 'ready' | 'silent' | 'old',
    /** `dropped` loses the reply after the relay took the request. */
    confirm: 'answers' as 'answers' | 'dropped' | 'refuses',
    delay: {check: 0, status: 0, confirm: 0} as Record<string, number>,
    async answer(route: string, body: Record<string, any>, authorization: string): Promise<Reply | undefined> {
      relay.calls.push({route, body, authorization, at: Date.now()});
      if (relay.delay[route]) await new Promise(resolve => setTimeout(resolve, relay.delay[route]));
      return route === 'check' ? check(body) : route === 'confirm' ? confirm(body) : {status: 200, body: {list: body.list, state: relay.states.get(id(body)) ?? 'none'}};
    },
  };
  const id = (body: Record<string, any>) => `${body.list}:${String(body.email).toLowerCase()}`;
  const only = (body: object, fields: string[]) => Object.keys(body).every(key => fields.includes(key));
  const refuse = (status: number, code: string, retryAfter?: number): Reply =>
    ({status, body: {code}, ...(retryAfter ? {headers: {'Retry-After': String(retryAfter)}} : {})});
  function check(body: Record<string, any>): Reply {
    if (relay.mode === 'old') return refuse(404, 'not_found');
    if (!only(body, ['email', 'list', 'turnstileToken', 'remoteIp'])) return refuse(400, 'managed_mail_message_invalid');
    if (relay.mode === 'silent') return refuse(503, 'subscriber_check_unavailable');
    if (!body.turnstileToken || String(body.turnstileToken).startsWith('bad-') || used.has(body.turnstileToken)) return refuse(403, 'subscriber_check_failed');
    used.add(body.turnstileToken);
    if (relay.minute-- <= 0) return refuse(429, 'managed_mail_limited', 41);
    if (relay.day-- <= 0) return refuse(429, 'subscriber_confirm_busy', 5 * 3600);
    const pass = `pass-${randomBytes(30).toString('base64url')}`;
    passes.set(pass, {key: id(body), mailed: false});
    return {status: 200, body: {checked: true, check: pass}};
  }
  function confirm(body: Record<string, any>): Reply | undefined {
    if (!only(body, ['email', 'list', 'check'])) return refuse(400, 'managed_mail_message_invalid');
    const pass = passes.get(body.check);
    if (relay.confirm === 'refuses' || !pass || pass.key !== id(body)) return refuse(403, 'subscriber_check_pass_refused');
    if (!pass.mailed) {
      pass.mailed = true;
      if (relay.states.get(pass.key) !== 'confirmed') { relay.states.set(pass.key, 'pending'); relay.mailed.push(body.email); }
    }
    return relay.confirm === 'dropped' ? undefined : {status: 202, body: {accepted: true}};
  }
  return relay;
}
