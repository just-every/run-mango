import {expect} from '@playwright/test';
import {consentEvidence} from '../move-in/support';
import {providerEdge} from './edge';
import {eventSigner} from './sendgrid-events';
import {installation, json, sender} from './harness';

const at = (name: string) => `${name}@example.test`;
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const kinds = ['known', 'new', 'pending', 'departed'] as const;
type Kind = typeof kinds[number];
/** Rounds of the timing comparison, and what the relay's later calls take. Together they are far above any answer's own time. */
const rounds = 12, statusMs = 300, confirmMs = 400;

/** A visitor of a Business tool on the built Worker, with production's order: the answer first, then the list. */
export async function relaySignup(builtWorker: string) {
  const edge = await providerEdge({companyMail: true}), relay = edge.relaySubscribers;
  const site = await installation(edge, eventSigner(), {managed: 'tool', builtWorker});
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    const carry = async (preset: string, names: string[]) => {
      const past = new Date(Date.now() - 30 * 86_400_000).toISOString(), files = [{name: `${preset}.csv`, preset,
        csv: ['email,OPTIN_TIME,CONFIRM_TIME', ...names.map(name => `${at(name)},${past},${past}`)].join('\n')}];
      const post = async (path: string, body: object) => json(await site.call(path, {method: 'POST', cookie, body}), 200);
      const {fingerprint} = await post('/api/audience/import-preview', {consent: consentEvidence, files});
      let {job} = await post('/api/audience/imports', {fingerprint});
      while (['queued', 'applying'].includes(job.state)) ({job} = await post(`/api/audience/imports/${job.id}/resume`, {}));
      expect(job.state).toBe('completed');
    };
    const each = (name: string) => Array.from({length: rounds}, (_, index) => `${name}-${index}`);
    await carry('csv-subscribed', ['known', ...each('known')]);
    await carry('csv-unsubscribed', ['departed', ...each('departed')]);
    for (const name of ['known', ...each('known')]) relay.states.set(`newsletter:${at(name)}`, 'confirmed');

    const {disclosure} = await json(await site.call('/subscribe/info'), 200);
    let visitor = 0;
    /** One visitor's own request, from a customer line of their own. Everything a stranger could compare is returned. */
    const signup = async (name: string, token = `good-${++visitor}`, ip = `2001:db8:${(++visitor).toString(16)}::1`) => {
      const started = performance.now();
      const response = await site.call('/subscribe', {method: 'POST', headers: {'CF-Connecting-IP': ip, 'X-Answer-First': '1'},
        body: {email: at(name), consent: true, disclosure, 'cf-turnstile-response': token}});
      const body = await response.text(), ms = performance.now() - started;
      return {ms, seen: {status: response.status, body, retryAfter: response.headers.get('Retry-After'), cookie: response.headers.get('Set-Cookie')}};
    };
    const settled = () => expect.poll(async () => (await site.rows(`SELECT (SELECT count(*) FROM oa_limits WHERE key GLOB 'signup-answered:*')
      +(SELECT count(*) FROM audience_signup_requests WHERE status='sending') AS n`))[0].n, {timeout: 20_000, intervals: [25]}).toBe(0);
    const status = async (name: string) => (await site.rows(`SELECT email_status AS status FROM contacts WHERE email='${at(name)}'`))[0]?.status;
    const history = async (name: string) => (await site.rows(`SELECT h.detail FROM contact_history h JOIN contacts c ON c.id=h.contact_id
      WHERE c.email='${at(name)}' ORDER BY h.occurred_at,h.id`)).map(row => row.detail as string);
    const request = async (name: string) => (await site.rows(`SELECT r.status FROM audience_signup_requests r JOIN consent_evidence e ON e.id=r.id
      WHERE e.destination='${at(name)}' ORDER BY r.created_at DESC`))[0]?.status;
    const refusals = async (reason: string) => (await site.rows(`SELECT COALESCE(SUM(refusals),0) AS n FROM signup_refusal_hours WHERE reason='${reason}'`))[0].n;
    const routes = (name: string, from: number) => relay.calls.slice(from).filter(call => call.body.email === at(name)).map(call => call.route);
    const mails = (name: string) => relay.mailed.filter(email => email === at(name)).length;

    expect((await signup('pending')).seen.status).toBe(202);
    await settled();
    expect(mails('pending')).toBe(1);

    // Every refusal of the check is one answer for everybody, and nothing but the check was asked or written.
    const failed = {status: 400, body: {error: 'verification_failed', detail: 'Complete the verification and try again.'}, retryAfter: null};
    const later = {status: 503, body: {error: 'signup_unavailable', detail: 'Signup is not working for the moment. Nothing was saved. Please try again later.'}, retryAfter: '600'};
    const busy = (when: string, retryAfter: string) => ({status: 429, body: {error: 'rate_limited', detail: `Too many signups right now. Please try again ${when}.`}, retryAfter});
    const written = () => site.rows(`SELECT (SELECT count(*) FROM contacts) AS contacts,(SELECT count(*) FROM consent_evidence) AS consents,
      (SELECT count(*) FROM audience_signup_requests) AS requests,(SELECT COALESCE(SUM(count),0) FROM oa_limits WHERE key='signup-global') AS counted`);
    const before = await written();
    for (const [name, set, expected, token] of [
      ['bad token', {}, failed, 'bad-token'], ['used token', {}, failed, 'spent-token'],
      ['full minute', {minute: 0}, busy('in a minute', '41')], ['full day', {day: 0}, busy('in 5 hours', '18000')],
      ['silent bot check', {mode: 'silent'}, later], ['relay without the call', {mode: 'old'}, later],
    ] as [string, Partial<typeof relay>, typeof failed, string?][]) {
      Object.assign(relay, set);
      const from = relay.calls.length;
      for (const kind of kinds) {
        const {seen} = await signup(kind, token);
        expect({...seen, body: JSON.parse(seen.body)}, `${name}, ${kind}`).toEqual({...expected, cookie: null});
        expect(routes(kind, from), `${name}, ${kind}`).toEqual(['check']);
      }
      Object.assign(relay, {minute: Infinity, day: Infinity, mode: 'ready'});
    }
    expect(await written()).toEqual(before);
    expect(await refusals('mail-service-busy')).toBe(8);
    expect(await refusals('mail-service-unavailable')).toBe(8);

    // A passed check gets the one sentence, whoever asks. Only people who are due a mail get one, and only one.
    const from = relay.calls.length, answers = [];
    for (const kind of kinds) answers.push((await signup(kind)).seen);
    for (const answer of answers) expect(answer).toEqual({status: 202, body: '{"status":"confirmation-required"}', retryAfter: null, cookie: null});
    await settled();
    expect(Object.fromEntries(kinds.map(kind => [kind, routes(kind, from)]))).toEqual({known: ['check'], new: ['check', 'status', 'confirm'],
      pending: ['check'], departed: ['check', 'status', 'confirm']});
    expect(kinds.map(mails)).toEqual([0, 1, 1, 1]);
    const confirm = relay.calls.findLast(call => call.route === 'confirm')!, asked = relay.calls.findLast(call => call.route === 'check')!;
    expect(Object.keys(asked.body).sort()).toEqual(['email', 'list', 'remoteIp', 'turnstileToken']);
    expect(confirm.body).toEqual({email: at('departed'), list: 'newsletter', check: expect.stringMatching(/^pass-/)});
    expect(confirm.authorization).toBe('Bearer managed-relay-test-key');
    // The check says nothing about the person: who left stays out until the relay reports their own Confirm.
    await site.control('/_golive/cron');
    expect(await status('departed')).toBe('unsubscribed');
    relay.states.set(`newsletter:${at('departed')}`, 'confirmed');
    await site.control('/_golive/cron');
    expect(await status('departed')).toBe('subscribed');

    // The answer's time says nothing either. The same visitors over and over, with a relay that is slow to look and to mail.
    Object.assign(relay.delay, {check: 20, status: statusMs, confirm: confirmMs});
    for (const name of each('pending')) relay.states.set(`newsletter:${at(name)}`, 'none');
    await Promise.all(each('pending').map(name => signup(name)));
    await settled();
    const times: Record<Kind, number[]> = {known: [], new: [], pending: [], departed: []};
    for (let round = 0; round < rounds; round++) {
      // Each kind takes each place in the order equally often.
      for (let place = 0; place < kinds.length; place++) {
        const kind = kinds[(round + place) % kinds.length], {seen, ms} = await signup(`${kind}-${round}`);
        expect(seen, `${kind}, round ${round}`).toEqual(answers[0]);
        times[kind].push(ms);
        await settled();
      }
    }
    const medians = Object.fromEntries(kinds.map(kind => [kind, Math.round(median(times[kind]))])) as Record<Kind, number>;
    console.log(`Signup answers through the relay, median of ${rounds} each: ${JSON.stringify(medians)} ms`);
    expect(Math.max(...Object.values(medians)) - Math.min(...Object.values(medians)), JSON.stringify(times)).toBeLessThan(statusMs / 3);
    for (const kind of ['new', 'departed']) for (const name of each(kind)) expect(mails(name)).toBe(1);
    for (const name of each('known')) expect(mails(name)).toBe(0);
    Object.assign(relay.delay, {check: 0, status: 0, confirm: 0});

    // Mango's own limit is the same wall for everybody, and somebody Mango knows uses it up like anybody else.
    const office = '2001:db8:0:ffff::1';
    await expect.poll(async () => (await site.rows("SELECT 3600-CAST(strftime('%s','now') AS INTEGER)%3600 AS left"))[0].left, {timeout: 60_000, intervals: [1000]}).toBeGreaterThan(30);
    // The pool's row keeps the last hour's count until the next signup, so both readings name the database's own hour.
    const {hour} = (await site.rows("SELECT CAST(strftime('%s','now') AS INTEGER)/3600 AS hour"))[0];
    const used = async () => (await site.rows(`SELECT COALESCE(SUM(count),0) AS n FROM oa_limits WHERE key='signup-global' AND window=${hour}`))[0].n;
    const spent = await used();
    for (const name of ['known-0', 'known-0', 'pending-0', ...Array.from({length: 28}, (_, index) => `office-${index}`)])
      expect((await signup(name, undefined, office)).seen.status, name).toBe(202);
    await settled();
    expect(await used()).toBe(spent + 31);
    for (const kind of ['known-1', 'office-new', 'pending-1', 'departed-1']) {
      const {seen} = await signup(kind, undefined, office);
      expect({status: seen.status, body: JSON.parse(seen.body)}, kind).toEqual({status: 429, body: {error: 'rate_limited', detail: 'Too many signups right now. Please try again in a few minutes.'}});
    }

    // Work that fails after the answer changes nothing for the visitor and leaves the owner a trace, with no mail claimed.
    const lost = await refusals('delivery-failed');
    relay.confirm = 'refuses';
    expect((await signup('unsent')).seen.status).toBe(202);
    await settled();
    expect([await request('unsent'), mails('unsent'), await refusals('delivery-failed')]).toEqual(['failed', 0, lost + 1]);
    expect((await history('unsent')).at(-1)).toBe('No confirmation was sent. The relay no longer took the visitor\'s check (more than 10 minutes old, or asked for with another key). The reader can sign up again.');
    // A reply lost on the way may have been a mail, so it is never repeated and never called sent.
    relay.confirm = 'dropped';
    expect((await signup('unclear')).seen.status).toBe(202);
    await settled();
    expect([await request('unclear'), mails('unclear'), await refusals('delivery-failed')]).toEqual(['failed', 1, lost + 2]);
    expect((await history('unclear')).join('\n')).toContain('answer to the confirmation request was lost');
    relay.confirm = 'answers';
    // The refused reader comes back and gets the mail.
    expect((await signup('unsent')).seen.status).toBe(202);
    await settled();
    expect([await request('unsent'), mails('unsent')]).toEqual(['sent', 1]);
    // A Worker that stops while the relay is mailing leaves a request nobody finishes. The Cron says so, and reads it back.
    relay.delay.confirm = 6000;
    expect((await signup('stopped')).seen.status).toBe(202);
    await expect.poll(() => routes('stopped', 0), {timeout: 10_000, intervals: [25]}).toContain('confirm');
    await site.control('/_golive/clock', {advanceMs: 180_000});
    await site.control('/_golive/cron');
    expect(await request('stopped')).toBe('failed');
    expect((await history('stopped')).join('\n')).toContain('Mango stopped before it read the relay');
    expect(await refusals('delivery-failed')).toBe(lost + 3);
    await expect.poll(() => mails('stopped'), {timeout: 10_000}).toBe(1);

    // The pass stays on the server: no log line, no stored row, no answer.
    const passes = relay.given(), logs = site.runtime.logs();
    expect(passes.length).toBeGreaterThan(rounds * 4);
    for (const secret of [...passes, 'good-1']) expect(logs.includes(secret)).toBe(false);
    expect(logs).toContain('"event":"mango.relay_mail_refused","route":"subscribers/check","status":404');
    for (const [table, column] of [['contact_history', 'detail'], ['consent_evidence', 'capture_source'], ['oa_limits', 'key'], ['audience_signup_requests', 'id']])
      expect(await site.rows(`SELECT 1 FROM ${table} WHERE instr(${column},'pass-')>0`)).toEqual([]);
    expect(answers.map(answer => answer.body).join()).not.toContain('pass-');
    expect(edge.unexpected).toEqual([]);
  } finally { await site.runtime.close(); await edge.close(); }
}
