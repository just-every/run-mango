import {test, expect} from '@playwright/test';
import {providerEdge} from './edge';
import {eventSigner} from './sendgrid-events';
import {installation, json, sender} from './harness';
import {relayConsent} from './relay-consent.mjs';
import {signupReports} from './signup-reports';
import {signupReportRestart} from './signup-report-restart.mjs';
import {walk0 as section0} from "./managed-mail.flow";

test("[SEND-001][SEND-008][OPER-001] managed access mail and owner marketing mail preserve handoff and reconciliation authority", async ({browser}, info) => {
  test.setTimeout(900000);
  await section0({browser} as any, info);
});

test("[SEND-001] a Business tool's relay list cannot confirm a request and its opt-out restricts email", async () => {
  test.setTimeout(600000);
  const edge = await providerEdge(), site = await installation(edge, eventSigner(), {managed:'tool'});
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method:'PUT', cookie, body:sender}), 200);
    // Relay confirmations do not deliver Mango's consent token, so guides and landing PDFs are refused and not promised.
    expect((await site.call('/api/audience/signup/guide', {method:'PUT', cookie})).status).toBe(409);
    expect((await json(await site.call('/api/audience/signup', {cookie}), 200)).guideUnavailable).toBe(true);
    expect((await json(await site.call('/api/audience/landing-pages', {cookie}), 200)).downloadsAvailable).toBe(false);
    const info = await json(await site.call('/subscribe/info'), 200);
    expect(info).toMatchObject({turnstileSiteKey:'go-live-subscribe-site-key', turnstileAction:'subscribe', guide:null});
    const subscribe = (email: string, token?: string) => site.call('/subscribe', {method:'POST', headers:{'CF-Connecting-IP':'198.51.100.31'},
      body:{email, consent:true, disclosure:info.disclosure, ...(token ? {'cf-turnstile-response':token} : {})}});
    // The relay verifies its own widget's token, so a form without one is refused before anything is recorded.
    expect((await subscribe('visitor@example.test')).status).toBe(400);
    // A token the relay refuses is answered as such and leaves nothing pending that would swallow the next signup.
    expect((await subscribe('visitor@example.test', 'spent-token')).status).toBe(400);
    // Mango spaces confirmations evenly; a visitor inside that spacing is told when to try again.
    let real = await subscribe('visitor@example.test', 'visitor-turnstile-token');
    if (real.status === 429) {
      await new Promise(resolve => setTimeout(resolve, Number(real.headers.get('Retry-After')) * 1000));
      real = await subscribe('visitor@example.test', 'visitor-turnstile-token');
    }
    expect(real.status).toBe(202);
    const confirm = edge.relaySubscribers.calls.find(call => call.route === 'confirm' && call.body.turnstileToken === 'visitor-turnstile-token')!;
    expect(confirm.body).toMatchObject({email:'visitor@example.test', turnstileToken:'visitor-turnstile-token', remoteIp:'198.51.100.31'});
    expect(confirm.authorization).toBe('Bearer managed-relay-test-key');
    expect(JSON.stringify(edge.relaySends)).not.toContain('visitor@example.test');
    const state = async () => (await site.rows("SELECT email_status FROM contacts WHERE email='visitor@example.test'"))[0].email_status;
    await site.control('/_golive/cron');
    expect(await state()).toBe('pending');
    expect(edge.relayEvents.calls).toHaveLength(0);
    // A carry can look exactly like a click. Even repeated reads confer no authority.
    edge.relaySubscribers.states.set(`${confirm.body.list}:visitor@example.test`, 'confirmed');
    await site.control('/_golive/cron');
    expect(await state()).toBe('pending');
    await site.control('/_golive/clock', {advanceMs: 86_400_000});
    await site.control('/_golive/cron');
    expect(await state()).toBe('pending');
    expect(await site.rows('SELECT confirmed_at FROM consent_confirmations WHERE confirmed_at IS NOT NULL')).toEqual([]);
    expect(edge.relayEvents.calls).toHaveLength(0);
  } finally { await site.runtime.close(); await edge.close(); }
  await relayConsent();
});

async function localConfirmationRetry() {
  const edge = await providerEdge(), site = await installation(edge, eventSigner(), {managed:'none'});
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method:'PUT', cookie, body:sender}), 200);
    const {disclosure} = await json(await site.call('/subscribe/info'), 200);
    const email = 'visitor@example.test';
    expect((await site.call('/subscribe', {method:'POST', headers:{'CF-Connecting-IP':'198.51.100.31'},
      body:{email, consent:true, disclosure}})).status).toBe(202);
    const link = new URL(/https:\/\/\S+\/consent\/confirm\/\S+/.exec(edge.relaySends.at(-1)!.body.text)![0]);
    const confirm = () => site.call(link.pathname, {method:'POST', body:{confirm:true}});
    expect((await site.call(link.pathname)).status).toBe(200);
    const state = async () => (await site.rows("SELECT email_status FROM contacts WHERE email='visitor@example.test'"))[0].email_status;
    expect(await state()).toBe('pending');
    expect((await confirm()).status).toBe(200);
    expect((await confirm()).status).toBe(410);
    expect(await state()).toBe('subscribed');
    // Retry on a later UTC day. The date belongs to the completed local confirmation.
    const [{confirmed_at}] = await site.rows('SELECT confirmed_at FROM consent_confirmations WHERE confirmed_at IS NOT NULL');
    const day = new Date(confirmed_at).toISOString().slice(0, 10);
    await site.control('/_golive/clock', {advanceMs: 86_400_000});
    edge.relayEvents.answers.push({status: 409, body: {code: 'business_paused'}});
    for (let tick = 0; tick < 3; tick++) {
      await site.control('/_golive/clock', {advanceMs: 61_000});
      await site.control('/_golive/cron');
    }
    expect(edge.relayEvents.calls).toHaveLength(2);
    const [paused, recorded] = edge.relayEvents.calls;
    expect(recorded).toEqual(paused);
    expect(edge.relayEvents.wire[0] === edge.relayEvents.wire[1]).toBe(true);
    expect(recorded).toEqual({authorization: 'Bearer managed-relay-test-key',
      body: {type: 'site.confirmed_signup', source_day: day, idempotency_key: expect.stringMatching(/^optin-[A-Za-z0-9_-]{43}$/)}});
  } finally { await site.runtime.close(); await edge.close(); }
}

test('[CONT-009][CONT-010] managed signup reports keep the first UTC confirmation across retries and lists', async () => {
  await localConfirmationRetry();
  await signupReports();
});

test('[CONT-009] the built Worker resumes legacy and dated signup reports after lost acknowledgements', signupReportRestart);
