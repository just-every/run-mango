import {expect} from '@playwright/test';
import {consentEvidence} from '../move-in/support';
import {providerEdge} from './edge';
import {consent, installation, json, sender} from './harness';
import {eventSigner} from './sendgrid-events';

export async function signupReports() {
  const day = 86_400_000;
  const midnight = (Math.floor(Date.now() / day) + 3) * day;
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner(), {managed: 'none', initialHeldClock: midnight - 600_000});
  const {calls, wire, answers} = edge.relayEvents;
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    const advance = (advanceMs: number) => site.control('/_golive/clock', {advanceMs});
    const cron = () => site.control('/_golive/cron');
    const post = async (path: string, body: object) => json(await site.call(path, {method: 'POST', cookie, body}), 200);
    const capture = async (email: string, messageCategory = 'newsletter') => {
      const {now} = await advance(2000);
      const before = edge.relaySends.length;
      const response = await site.call('/api/contacts/consent', {method: 'POST', cookie, body: {
        ...consent, contact: {email}, messageCategory, occurredAt: new Date(now).toISOString(),
      }});
      expect(response.status).toBe(201);
      expect(edge.relaySends).toHaveLength(before + 1);
      const message = edge.relaySends.at(-1)!.body;
      expect(message.to === email).toBe(true);
      const link = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(message.text)![0];
      return async () => {
        const response = await site.call(new URL(link).pathname, {method: 'POST', body: {confirm: true}});
        expect(response.status).toBe(200);
      };
    };

    // An imported confirmation after the cursor is history, even alongside new pending proofs.
    const iso = (at: number) => new Date(at).toISOString();
    const {fingerprint} = await post('/api/audience/import-preview', {consent: consentEvidence, files: [{
      name: 'recent.csv', preset: 'csv-subscribed', csv: [
        'email,OPTIN_TIME,CONFIRM_TIME',
        `history@example.test,${iso(midnight - day - 800_000)},${iso(midnight - day - 700_000)}`,
        `unconfirmed@example.test,${iso(midnight - day - 800_000)},`,
      ].join('\n'),
    }]});
    let {job} = await post('/api/audience/imports', {fingerprint});
    while (['queued', 'applying'].includes(job.state)) ({job} = await post(`/api/audience/imports/${job.id}/resume`, {}));
    expect(job.state).toBe('completed');
    expect(await site.count('contacts')).toBe(2);
    expect(await site.rows('SELECT confirmed_at FROM consent_evidence WHERE confirmed_at IS NOT NULL'))
      .toEqual([{confirmed_at: midnight - day - 700_000}]);
    // Even for the same address, an earlier CSV time cannot own the key or set its day.
    const first = await capture('history@example.test');
    const second = await capture('second@example.test');
    await capture('pending@example.test');
    await cron();
    expect(calls).toHaveLength(0);

    const {now} = await advance(0);
    await advance(midnight - 1 - now);
    await first();
    await advance(1);
    await second();
    await cron();
    expect(calls).toHaveLength(0); // Still inside the one-minute settlement window.
    await advance(day);
    // The relay recorded the first event but the response was lost at the gateway.
    answers.push({status: 503, body: {code: 'gateway_error'}}, {status: 200, body: {status: 'duplicate'}});
    await cron();
    expect(calls).toHaveLength(1);
    await advance(day);
    await cron();
    expect(calls).toHaveLength(3);
    expect(wire[1] === wire[0]).toBe(true);
    const key = expect.stringMatching(/^optin-[A-Za-z0-9_-]{43}$/);
    expect([calls[0], calls[2]].map(call => call.body)).toEqual([midnight - 1, midnight].map(at => ({
      type: 'site.confirmed_signup', idempotency_key: key, source_day: iso(at).slice(0, 10),
    })));
    expect(calls[0].body.idempotency_key !== calls[2].body.idempotency_key).toBe(true);

    for (const list of ['newsletter', 'workshops']) {
      await advance(day);
      const reconfirm = await capture('history@example.test', list);
      await reconfirm();
      await advance(61_000);
      answers.push({status: 200, body: {status: 'duplicate'}});
      await cron();
      expect(wire.at(-1) === wire[0]).toBe(true);
    }
    await cron();
    expect(calls).toHaveLength(5);
    expect(edge.sends).toHaveLength(0);
    expect(edge.unexpected).toEqual([]);
  } finally { await site.runtime.close(); await edge.close(); }
}
