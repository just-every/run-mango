import { expect, test } from '@playwright/test';
import disposableDomains from 'disposable-email-domains' with { type: 'json' };
import { createApp } from '../../src/core/app/app';
import { runScheduled } from '../../src/core/app/scheduled';
import { createBlobStore } from '../../src/core/platform/blobs';
import { requests } from '../audience-controls/runtime';
import { fixture } from '../prior-approval/fixture';

test('[FORM-006] confirmed referrals unlock code, file and manual milestones once', async ({page}) => {
  test.setTimeout(90_000);
  const harness = await fixture(false, true);
  try {
    const f = harness.current;
    f.platform.blobs = createBlobStore(await harness.bucket());
    const app = createApp(f.bindings, f.platform, undefined, true);
    const origin = f.platform.config.publicBaseUrl.origin;
    const operator = await requests(f);
    const path = '/api/audience/referrals';
    const reader = 'referrer@example.test';
    const configure = (input: unknown) => operator.call(`${path}/milestones`, input);

    const call = (target: string, body?: unknown) => app.fetch(new Request(new URL(target, origin), {
      method: body === undefined ? 'GET' : 'POST',
      headers: {'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.44'},
      ...(body === undefined ? {} : {body: JSON.stringify(body)}),
    }), f.bindings);
    const {disclosure} = await (await call('/subscribe/info')).json() as {disclosure: string};
    const subscribe = async (email: string, referral?: string) => {
      const sharedLink = referral && new URL(referral);
      const response = await call(sharedLink ? sharedLink.pathname : '/subscribe', {
        email, consent: true, disclosure,
        ...(sharedLink ? {referral: sharedLink.searchParams.get('ref')} : {}),
      });
      expect(response.status).toBe(202);
    };
    const latestConfirmation = (email: string) => {
      const message = f.outbound.filter(mail => mail.to.includes(email) && mail.text.includes('/consent/confirm/')).at(-1);
      expect(message).toBeDefined();
      return new URL(message!.text.match(/https:\/\/\S+/)![0]).pathname;
    };
    const confirm = (target: string) => call(target, {confirm: true});
    const rewardMail = () => f.outbound.filter(mail => mail.to.includes(reader) && !mail.text.includes('/consent/confirm/'));
    const readAwards = async () => (await operator.json(path)).awards;

    const codeMilestone = {threshold: 3, title: 'Reader code', kind: 'code', reward: 'READ-TOGETHER'};
    expect((await operator.call(`${path}/milestones`, codeMilestone, 'POST', false)).status).toBe(401);
    expect((await configure(codeMilestone)).status).toBe(201);
    expect((await configure(codeMilestone)).status).toBe(409);
    const file = new FormData();
    file.set('threshold', '4');
    file.set('title', 'Reading guide');
    file.set('kind', 'file');
    file.set('file', new File(['The reading guide'], 'guide.txt', {type: 'text/plain'}));
    expect((await configure(file)).status).toBe(201);
    expect((await configure({threshold: 5, title: 'Reader gift', kind: 'manual', reward: 'Reply to arrange your gift.'})).status).toBe(201);

    await subscribe(reader);
    const readerContact = (await operator.json(`/api/contacts/search?address=${encodeURIComponent(reader)}`)).contacts[0];
    expect((await operator.call(`${path}/links/${readerContact.id}`, {})).status).toBe(404);
    const readerConfirmation = latestConfirmation(reader);
    await page.setContent(await (await call(readerConfirmation)).text());
    await expect(page.getByRole('textbox')).toHaveCount(0);
    const confirmation = await confirm(readerConfirmation);
    expect(confirmation.status).toBe(200);
    await page.setContent(await confirmation.text());
    const referral = new URL(await page.getByRole('textbox').inputValue());
    expect(referral.origin).toBe(origin);
    expect(referral.pathname).toBe('/subscribe');
    expect((await operator.json(`${path}/links/${readerContact.id}`, {})).url).toBe(referral.href);

    await subscribe('pending@example.test', referral.href);
    expect((await call(latestConfirmation('pending@example.test'))).status).toBe(200);
    const disposableEmail = `temporary@${disposableDomains[0]}`;
    await subscribe(disposableEmail, referral.href);
    expect((await confirm(latestConfirmation(disposableEmail))).status).toBe(200);
    const mailCount = f.outbound.length;
    await subscribe(' REFERRER@EXAMPLE.TEST ', referral.href);
    expect(f.outbound).toHaveLength(mailCount);

    for (const email of ['first@example.test', 'second@example.test']) {
      await subscribe(email, referral.href);
      expect((await confirm(latestConfirmation(email))).status).toBe(200);
    }
    expect(await readAwards()).toEqual([]);
    expect(rewardMail()).toHaveLength(0);

    await subscribe('third@example.test', referral.href);
    const third = latestConfirmation('third@example.test');
    const race = await Promise.all([confirm(third), confirm(third)]);
    expect(race.filter(response => response.status === 200)).toHaveLength(1);
    expect((await confirm(third)).status).toBe(410);
    await subscribe('THIRD@EXAMPLE.TEST', referral.href);
    expect(rewardMail()).toHaveLength(1);
    expect(rewardMail()[0]).toMatchObject({to: [reader], text: expect.stringContaining(codeMilestone.reward)});
    expect(await readAwards()).toEqual([expect.objectContaining({kind: 'code', state: 'sent', fulfilledAt: expect.any(Number)})]);

    expect((await operator.call('/api/settings/opt-in/hosted', {mode: 'single'}, 'PUT')).status).toBe(200);
    let refusals = 0;
    f.respondToSend(mail => {
      if (typeof mail.text !== 'string' || !mail.text.includes('Reading guide')) return;
      refusals++;
      return Response.json({name: 'rate_limit_exceeded'}, {status: 429, headers: {'Retry-After': refusals === 1 ? '90' : 'malformed'}});
    });
    await subscribe('fourth@example.test', referral.href);
    expect((await confirm(latestConfirmation('fourth@example.test'))).status).toBe(200);
    expect(refusals).toBe(1);
    expect(rewardMail()).toHaveLength(1);
    const queued = (await readAwards()).find((award: {kind: string}) => award.kind === 'file');
    expect(queued).toMatchObject({state: 'queued', fulfilledAt: null});

    // Advance the due time without waiting for the provider's retry interval.
    async function makeRetryDue(minDelayMs: number) {
      const pending = await f.db.prepare('SELECT available_at, attempted_at FROM subscriber_referral_awards WHERE id = ?')
        .bind(queued.id).first<{available_at: number; attempted_at: number}>();
      expect(pending!.available_at - pending!.attempted_at).toBeGreaterThanOrEqual(minDelayMs);
      await f.db.prepare('UPDATE subscriber_referral_awards SET available_at = ? WHERE id = ?').bind(Date.now(), queued.id).run();
    }
    const cron = () => runScheduled({scheduledTime: Date.now()} as ScheduledController, f.bindings, async () => f.services.lifecycleRuntime);
    await makeRetryDue(90_000);
    await cron();
    expect(refusals).toBe(2);
    expect(rewardMail()).toHaveLength(1);
    await makeRetryDue(60_000);
    f.respondToSend();
    await cron();
    await cron();
    expect(rewardMail()).toHaveLength(2);

    await subscribe('fifth@example.test', referral.href);
    expect((await confirm(latestConfirmation('fifth@example.test'))).status).toBe(200);
    expect(rewardMail()).toHaveLength(3);
    const fileMessage = rewardMail().find(mail => mail.text.includes('Reading guide'));
    const download = new URL(fileMessage!.text.match(/https:\/\/\S+/)![0]);
    expect((await call(download.href + 'invalid')).status).toBe(404);
    const response = await call(download.href);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment;/);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.text()).toBe('The reading guide');

    // Exercise separate D1 and R2 bindings even though the test signing authority matches.
    const other = await fixture(false, true);
    try {
      const company = other.current;
      company.platform.blobs = createBlobStore(await other.bucket());
      company.platform.config.publicBaseUrl = new URL('https://another-company.example.test');
      const otherApp = createApp(company.bindings, company.platform, undefined, true);
      const otherCall = (target: string, body?: unknown) => otherApp.fetch(new Request(new URL(target, company.platform.config.publicBaseUrl), {
        method: body === undefined ? 'GET' : 'POST',
        headers: {'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.44'},
        ...(body === undefined ? {} : {body: JSON.stringify(body)}),
      }), company.bindings);
      expect((await otherCall(download.pathname)).status).toBe(404);
      const info = await (await otherCall('/subscribe/info')).json() as {disclosure: string};
      expect((await otherCall(referral.pathname + referral.search, {email: 'other-reader@example.test', consent: true, disclosure: info.disclosure})).status).toBe(202);
      expect((await company.db.prepare('SELECT evidence_id FROM subscriber_referrals').all()).results).toEqual([]);
      expect((await company.db.prepare('SELECT id FROM subscriber_referral_awards').all()).results).toEqual([]);
    } finally {
      await other.dispose();
    }

    const manual = (await readAwards()).find((award: {kind: string}) => award.kind === 'manual');
    expect(manual).toMatchObject({state: 'sent', fulfilledAt: null});
    expect(rewardMail().find(mail => mail.text.includes('Reader gift'))?.text).toContain('Reply to arrange your gift.');
    const recorded = await operator.json(`${path}/awards/${manual.id}/fulfill`, {});
    expect(recorded.fulfilledAt).toEqual(expect.any(Number));
    expect(await operator.json(`${path}/awards/${manual.id}/fulfill`, {})).toEqual(recorded);
    expect((await readAwards()).find((award: {id: string}) => award.id === manual.id)).toMatchObject(recorded);
    file.set('threshold', '6');
    file.set('title', 'Missing reading guide');
    const added = await configure(file);
    expect(added.status).toBe(201);
    const {id: missingFile} = await added.json() as {id: string};
    await f.platform.blobs.delete(`referral-rewards/${missingFile}`);
    const originalFirst = latestConfirmation('first@example.test');
    const first = (await operator.json('/api/contacts/search?address=first%40example.test')).contacts[0];
    const unsubscribe = await f.services.audienceService.issueUnsubscribeToken(first.id, 'email');
    expect((await confirm(`/unsubscribe/${unsubscribe.token}`)).status).toBe(200);
    await subscribe('first@example.test', referral.href);
    expect(latestConfirmation('first@example.test')).not.toBe(originalFirst);
    expect((await confirm(latestConfirmation('first@example.test'))).status).toBe(200);
    expect(await readAwards()).toHaveLength(3);
    await subscribe('sixth@example.test', referral.href);
    expect((await confirm(latestConfirmation('sixth@example.test'))).status).toBe(200);
    expect(await readAwards()).toContainEqual(expect.objectContaining({title: 'Missing reading guide', state: 'failed', fulfilledAt: null}));
    expect(rewardMail()).toHaveLength(3);
  } finally {
    await harness.dispose();
  }
});
