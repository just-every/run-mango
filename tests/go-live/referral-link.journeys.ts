import {expect, test} from '@playwright/test';
import {providerEdge} from './edge';
import {availableTransport, installation, json, sender} from './harness';
import {eventSigner} from './sendgrid-events';

test('[FORM-006] a reader shares their referral link and a new reader completes hosted signup', async ({page}) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method:'PUT', cookie, body:sender}), 200);
    await page.context().setExtraHTTPHeaders({'CF-Connecting-IP':'192.0.2.174'});

    async function subscribe(path: string, email: string) {
      await availableTransport(site);
      expect((await page.goto(path))?.status()).toBe(200);
      await page.getByLabel('Email address').fill(email);
      await page.getByRole('checkbox').check();
      const submitted = page.waitForResponse(response => new URL(response.url()).pathname === '/subscribe' && response.request().method() === 'POST');
      await page.getByRole('button', {name:'Request confirmation'}).click();
      expect((await submitted).status()).toBe(202);
      await expect(page.getByRole('status')).toContainText('Request received');
      const message = edge.sends.find(send => send.to === email);
      const text = message?.body.content.find((part: {type: string}) => part.type === 'text/plain').value;
      const confirmation = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(text ?? '')?.[0];
      expect(confirmation).toBeDefined();
      await page.goto(site.local(confirmation!));
      await page.getByRole('button', {name:'Confirm subscription'}).click();
      await expect(page.getByRole('heading', {name:'Subscription confirmed'})).toBeVisible();
    }

    await subscribe(site.runtime.url + '/subscribe', 'browser-referrer@example.test');
    const shared = new URL(await page.getByLabel('Your referral link').inputValue());
    expect(shared.origin).toBe(site.runtime.url);
    expect(shared.pathname).toBe('/subscribe');
    await subscribe(shared.href, 'browser-referred@example.test');

    expect(await site.rows(`SELECT a.email AS referrer, b.email AS referred, r.confirmed_at AS confirmedAt
      FROM subscriber_referrals r JOIN contacts a ON a.id = r.referrer_id JOIN contacts b ON b.id = r.referred_id`))
      .toEqual([{referrer:'browser-referrer@example.test', referred:'browser-referred@example.test', confirmedAt:expect.any(Number)}]);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
