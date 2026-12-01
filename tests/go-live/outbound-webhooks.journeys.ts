import { createHmac, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import type { WebhookDelivery } from '../../src/core/features/integrations/outbound-webhooks/events';
import { archiveRecords } from '../portability/flows';
import { openPage } from '../support/navigation';
import { providerEdge } from './edge';
import { approve, dispatch, draftCampaign, installation, json, sender } from './harness';
import { eventSigner } from './sendgrid-events';
import { wooCommerceEdge } from './woocommerce-edge';

const path = '/api/settings/outbound-webhooks';
const receiver = 'https://receiver.example.test';
const email = 'woo-reader@example.test';

test('[INT-008] owner subscriptions deliver signed events with durable retries and an attempt log', async ({page}) => {
  const woo = wooCommerceEdge();
  const receipts = new Map<string, {raw: string; time: string; signatureValid: boolean; status: number}[]>();
  let secret = '', expiredCalls = 0, redirectedCalls = 0;
  const edge = await providerEdge({
    woo: woo.handle,
    links: {[receiver + '/events']: {}, 'https://woo.example.test/': {}},
    async sending(url, request, response) {
      if (url.origin !== receiver || request.method !== 'POST') return false;
      if (url.pathname === '/expired') {
        expiredCalls++;
        response.writeHead(307, {Location: receiver + '/redirected'});
      } else if (url.pathname === '/redirected') {
        redirectedCalls++;
        response.writeHead(204);
      } else {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk);
        const raw = Buffer.concat(chunks).toString();
        const id = String(request.headers['mango-event-id']), time = String(request.headers['mango-timestamp']);
        const mac = createHmac('sha256', secret).update(time + '.' + raw).digest('hex');
        const signatureValid = request.headers['mango-signature'] === 'v1=' + mac
          && request.headers['idempotency-key'] === id && JSON.parse(raw).id === id;
        const attempts = receipts.get(id) ?? [];
        const status = attempts.length === 2 ? 204 : 503;
        attempts.push({raw, time, signatureValid, status});
        receipts.set(id, attempts);
        response.writeHead(status);
      }
      response.end();
      return true;
    },
  });
  const site = await installation(edge, eventSigner(), {networkHosts: ['receiver.example.test', 'woo.example.test']});
  try {
    const cookie = await site.open();
    const admin = await site.open('webhook-admin@example.test', 'webhook-admin');
    await json(await site.call('/api/operators/webhook-admin/role', {method: 'PUT', cookie, body: {role: 'admin'}}), 200);
    expect((await site.call(path)).status).toBe(401);
    expect((await site.call(path, {cookie: admin})).status).toBe(403);
    const subscribe = (url: string, events = ['converted'], authority = cookie) => site.call(path, {method: 'POST', cookie: authority, body: {url, events}});
    expect((await subscribe(receiver + '/events', ['converted'], admin)).status).toBe(403);
    for (const url of ['http://receiver.example.test', 'https://127.1/', 'https://receiver.local/', 'https://user@receiver.example.test/', 'https://unknown.example.test/']) {
      const response = await subscribe(url);
      expect(response.status, url + ' ' + await response.text()).toBe(400);
    }
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    await site.control('/_golive/sender-evidence');
    const wooSigning = randomUUID();
    await json(await site.call('/api/settings/woocommerce', {method: 'PUT', cookie, body: {
      url: 'https://woo.example.test/', key: 'synthetic-mango-1', secret: 'synthetic-mango-2', signingSecret: wooSigning,
      exclusiveSecret: true, pluginEnabled: true,
    }}), 200);
    await page.context().addCookies([{name: cookie.split('=')[0], value: cookie.split('=')[1], url: site.runtime.url}]);
    await openPage(page, site.runtime.url + '/app/settings');
    const section = page.locator('section[aria-labelledby="outbound-webhooks-title"]');
    await section.getByLabel('Webhook endpoint').fill(receiver + '/events');
    for (const name of ['Form submitted', 'Subscribed', 'Consent confirmed', 'Unsubscribed', 'Message sent', 'Link clicked', 'Converted', 'Flow entered', 'Flow exited']) {
      await section.getByRole('checkbox', {name, exact: true}).check();
    }
    const creating = page.waitForResponse(response => new URL(response.url()).pathname === path && response.request().method() === 'POST', {timeout: 15_000});
    await section.getByRole('button', {name: 'Subscribe endpoint'}).click();
    const created = await creating;
    expect(created.status(), created.ok() ? undefined : await created.text()).toBe(201);
    const secretBox = section.getByLabel('Webhook signing secret');
    secret = await secretBox.inputValue();
    expect(Boolean(secret)).toBe(true);
    await section.getByRole('button', {name: 'Hide signing secret'}).click();
    await expect(secretBox).toHaveCount(0);
    const inventory = await json(await site.call(path, {cookie}), 200);
    expect(JSON.stringify(inventory).includes(secret)).toBe(false);
    const subscription = inventory.subscriptions[0];
    expect((await subscribe(receiver + '/events')).status).toBe(409);
    const log = async (id = subscription.id): Promise<WebhookDelivery[]> =>
      (await json(await site.call(path + '/' + id + '/deliveries', {cookie}), 200)).deliveries;
    expect(await log()).toEqual([]);

    const {disclosure} = await json(await site.call('/subscribe/info'), 200);
    const signup = () => site.call('/subscribe', {method: 'POST', body: {email, disclosure, consent: true}, headers: {'CF-Connecting-IP': '192.0.2.74'}});
    await json(await signup(), 202);
    await json(await signup(), 202);
    expect((await log()).map(row => row.type)).toEqual(['form.submitted']);
    const confirmations = edge.sends.filter(send => send.to === email);
    expect(confirmations).toHaveLength(1);
    const confirm = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(confirmations[0].body.content.find((part: {type: string}) => part.type === 'text/plain').value)![0];
    const confirmation = await fetch(site.local(confirm), {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: 'confirm=true'});
    expect(confirmation.status).toBe(200);
    const {id: contactId} = (await json(await site.call('/api/audience/search?address=' + encodeURIComponent(email), {cookie}), 200)).contacts[0];

    const {id: flowId} = await json(await site.call('/api/flows', {method: 'POST', cookie, body: {
      kind: 'woocommerce-abandoned-checkout', name: 'Welcome checkout', tag: 'returning-reader',
    }}), 201);
    await json(await site.call('/api/flows/' + flowId + '/activate', {method: 'POST', cookie, body: {revisionId: flowId}}), 200);
    const connection = await json(await site.call('/api/settings/woocommerce', {cookie}), 200);
    const pluginPath = new URL(connection.webhookUrl).pathname + '/plugin';
    const flowTime = (await site.control('/_golive/clock', {advanceMs: 1000})).now;
    const raw = JSON.stringify({version: 1, id: randomUUID(), kind: 'abandoned_checkout', occurredAt: new Date(flowTime).toISOString(),
      customerId: '11', checkoutId: randomUUID(), checkoutStartedAt: new Date(flowTime - 3600000).toISOString(),
      products: ['21'], consent: {analytics: true, marketing: true}, gpc: false});
    const timestamp = String(Math.floor(flowTime / 1000));
    const pluginHeaders = {'Content-Type': 'application/json', 'X-Mango-Timestamp': timestamp,
      'X-Mango-Signature': createHmac('sha256', wooSigning).update('mango-plugin-v1\n' + timestamp + '.' + raw).digest('base64')};
    for (let i = 0; i < 2; i++) await json(await site.call(pluginPath, {method: 'POST', raw, headers: pluginHeaders}), 204);

    const now = (await site.control('/_golive/clock', {hold: true})).now;
    const due = new Date(now + 60_000);
    const campaign = await draftCampaign(site, cookie, 'Webhook newsletter', [email], due);
    await json(await site.call('/api/settings/link-hosts', {method: 'PUT', cookie, body: {hosts: 'mango.example.test,shop.example.test'}}), 200);
    await json(await site.call('/api/campaign-revisions/' + campaign.revisionId, {method: 'PATCH', cookie,
      body: {emailBody: '<p>Visit the <a href="https://shop.example.test/market">spring market</a>.</p>', trackingEnabled: true}}), 200);
    await approve(site, cookie, campaign);
    await site.control('/_golive/clock', {advanceMs: 61_000, hold: false});
    await dispatch(site, campaign.campaignId, due);
    const message = edge.sends.findLast(send => send.to === email && send.body.headers?.['List-Unsubscribe'])!;
    const html = message.body.content.find((part: {type: string}) => part.type === 'text/html').value;
    const click = new URL(/href="(https:\/\/[^" ]+\/l\/[^" ]+)"/.exec(html)![1]).pathname;
    expect((await site.call(click, {headers: {'User-Agent': 'Mozilla/5.0 Mango reader'}})).status).toBe(302);
    expect((await site.call(click, {headers: {'User-Agent': 'Proofpoint URL scanner'}})).status).toBe(302);

    const {token} = await json(await site.call('/api/settings/integrations', {method: 'POST', cookie, body: {name: 'Conversion fixture', scopes: ['events:write']}}), 201);
    const conversion = {eventId: randomUUID(), occurredAt: new Date(now).toISOString(),
      contactId, metric: 'purchase', kind: 'conversion', valueMinor: 500, currency: 'AUD'};
    const convert = (body: typeof conversion) => site.call('/api/integrations/v1/events', {method: 'POST', body, headers: {Authorization: 'Bearer ' + token}});
    expect((await json(await convert(conversion), 200)).status).toBe('recorded');
    expect((await json(await convert(conversion), 200)).status).toBe('replayed');
    const unsubscribe = await site.control('/_golive/unsubscribe-link', {contactId});
    expect((await fetch(site.local(unsubscribe.url), {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: 'confirm=true'})).status).toBe(200);

    const expected = ['clicked', 'confirmed', 'converted', 'converted', 'flow.entered', 'flow.exited', 'form.submitted', 'message.sent', 'subscribed', 'unsubscribed'];
    expect((await log()).map(row => row.type).sort()).toEqual(expected);
    await Promise.all([site.control('/_golive/cron'), site.control('/_golive/cron')]);
    expect([...receipts.values()].every(attempts => attempts.length === 1)).toBe(true);
    await site.control('/_golive/cron');
    expect([...receipts.values()].every(attempts => attempts.length === 1)).toBe(true);
    // Jump just beyond each persisted due time, leaving the real worker in charge of backoff.
    for (let i = 0; i < 2; i++) {
      const pending = (await log()).filter(row => row.state === 'pending');
      const clock = await site.control('/_golive/clock');
      await site.control('/_golive/clock', {advanceMs: Math.max(...pending.map(row => row.nextAt)) - clock.now + 1});
      await site.control('/_golive/cron');
    }
    await site.control('/_golive/cron');
    expect(receipts.size).toBe(expected.length);
    for (const delivery of await log()) {
      expect(delivery.state).toBe('delivered');
      expect(delivery.attempts.map(row => row.httpStatus)).toEqual([503, 503, 204]);
      const attempts = receipts.get(delivery.eventId)!;
      expect(attempts.map(row => row.status)).toEqual([503, 503, 204]);
      expect(attempts.every(row => row.signatureValid && !row.raw.includes(email))).toBe(true);
      expect(new Set(attempts.map(row => row.raw)).size).toBe(1);
      expect(new Set(attempts.map(row => row.time)).size).toBe(3);
      expect(JSON.parse(attempts[0].raw)).toMatchObject({id: delivery.eventId, type: delivery.type, data: {contactId}});
    }
    expect([...receipts.values()].map(attempts => JSON.parse(attempts[0].raw))
      .filter(event => event.type === 'converted').map(event => event.data.source).sort()).toEqual(['custom', 'placed-order']);

    await section.getByRole('button', {name: 'Delivery log'}).click();
    const conversionLog = section.locator('article').filter({hasText: 'Converted · Delivered'}).first();
    await expect(conversionLog.getByRole('heading', {name: 'Converted · Delivered'})).toBeVisible();
    await expect(conversionLog.getByRole('listitem').filter({hasText: 'HTTP 503'})).toHaveCount(2);
    await expect(conversionLog.getByRole('listitem').filter({hasText: 'HTTP 204'})).toBeVisible();
    await section.getByRole('button', {name: 'Disable endpoint'}).click();
    await section.getByRole('button', {name: 'Confirm disable'}).click();
    await expect(section.getByText('Disabled', {exact: true})).toBeVisible();
    const {subscription: shortLived} = await json(await subscribe(receiver + '/expired'), 201);
    await json(await convert({...conversion, eventId: randomUUID()}), 200);
    await site.control('/_golive/cron');
    expect(expiredCalls).toBe(1);
    expect(redirectedCalls).toBe(0);
    const [pending] = await log(shortLived.id);
    expect(pending.attempts).toMatchObject([{outcome: 'redirect_refused', httpStatus: 307}]);
    const clock = await site.control('/_golive/clock');
    await site.control('/_golive/clock', {advanceMs: pending.expiresAt - clock.now + 1});
    await site.control('/_golive/cron');
    expect((await log(shortLived.id))[0].state).toBe('expired');
    expect(expiredCalls).toBe(1);
    expect((await log()).length).toBe(expected.length);

    const archive = await archiveRecords({call: (route: string, init: Parameters<typeof site.call>[1]) =>
      site.call(route, {...init, headers: {...init?.headers, Origin: site.runtime.url}})}, cookie);
    expect(archive.some((entry: {kind: string; items?: {table?: string}[]}) =>
      entry.items?.some(item => item.table?.startsWith('outbound_webhook_')))).toBe(false);
    expect(JSON.stringify(archive).includes(secret)).toBe(false);
    expect(edge.unexpected).toEqual([]);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
