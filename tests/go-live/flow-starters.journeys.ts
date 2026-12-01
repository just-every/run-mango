import {expect, test} from '@playwright/test';
import {randomUUID} from 'node:crypto';
import type {FlowGraph} from '../../src/core/features/flows/graph';
import {openPage, reloadPage} from '../support/navigation';
import {providerEdge} from './edge';
import {confirmedContact, installation, json, sender} from './harness';
import {eventSigner} from './sendgrid-events';
import {wooCommerceEdge} from './woocommerce-edge';
import {wooPluginSender} from './woocommerce-plugin-journey';

test('[FLOW-012] lifecycle starters estimate recent volume and save editable drafts without delivery authority', async ({page}) => {
  test.setTimeout(240000);
  page.setDefaultTimeout(30000);
  const woo = wooCommerceEdge();
  const edge = await providerEdge({woo: woo.handle, links: {'https://woo.example.test/': {}}});
  try {
    const site = await installation(edge, eventSigner(), {networkHosts: ['woo.example.test']});
    try {
      const cookie = await site.open();
      const libraryPath = '/api/flow-drafts/starters';
      await json(await site.call(libraryPath), 401);
      const readStarters = async () => (await json(await site.call(libraryPath, {cookie}), 200)).starters;
      expect(await readStarters()).toMatchObject([
        {id: 'welcome', weeklyEnrollments: 0},
        {id: 'abandoned-checkout', weeklyEnrollments: 0},
      ]);

      await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
      await site.control('/_golive/sender-evidence');
      await confirmedContact(site, edge, cookie, woo.state.customer.email, 'Starter reader');
      const day = 86400000;
      const now = (await site.control('/_golive/clock')).now;
      const connection = {url: 'https://woo.example.test/', key: 'synthetic-mango-1', secret: 'synthetic-mango-2',
        signingSecret: 'synthetic-mango-3', exclusiveSecret: true, pluginEnabled: true};
      await json(await site.call('/api/settings/woocommerce', {method: 'PUT', cookie, body: connection}), 200);
      const {webhookUrl} = await json(await site.call('/api/settings/woocommerce', {cookie}), 200);
      const send = wooPluginSender(site, new URL(webhookUrl).pathname, connection.signingSecret);
      for (const daysAgo of [2, 6]) {
        const occurredAt = now - daysAgo * day;
        const checkout = {version: 1, id: randomUUID(), kind: 'abandoned_checkout', checkoutId: randomUUID(),
          occurredAt: new Date(occurredAt).toISOString(), checkoutStartedAt: new Date(occurredAt - 3600000).toISOString(),
          customerId: String(woo.state.customer.id), products: ['21'], consent: {analytics: true, marketing: true}, gpc: false};
        await json(await send(checkout), 204);
        await json(await send(checkout), 204);
      }
      const events = [
        ['old', -8, '{"observation":"abandoned_checkout"}'],
        ['future', 1, '{"observation":"abandoned_checkout"}'],
        ['started', -2, '{"observation":"started_checkout"}'],
        ['cart-only', -2, '{"observation":"online-store-cart-webhook"}'],
        ['opaque-history', -2, 'invalid JSON'],
      ] as const;
      const rows = events.map(([id, days, payload]) => `(
        '${id}', 'woocommerce:starter-fixture', 'cart', 'checkout:${id}', NULL, ${now + days * day},
        '${payload}', 'digest:${id}', ${now}, ${now}
      )`);
      await site.runtime.sql(`INSERT INTO source_records
        (id, provider, source_type, provider_source_id, contact_id, occurred_at, payload, payload_digest, created_at, updated_at)
        VALUES ${rows.join(',')} RETURNING id`);

      const noDelivery = async () => site.rows(`SELECT
        (SELECT count(*) FROM woocommerce_flow_enrollments) AS enrollments,
        (SELECT count(*) FROM recipient_steps) AS recipients,
        (SELECT count(*) FROM step_dispatches) AS dispatches`);
      const providerSends = edge.sends.length;
      const readDrafts = async (): Promise<Array<{id: string; graph: FlowGraph}>> =>
        (await json(await site.call('/api/flow-drafts', {cookie}), 200)).revisions;
      const starters = await readStarters();
      expect(starters).toMatchObject([
        {id: 'welcome', weeklyEnrollments: 1},
        {id: 'abandoned-checkout', weeklyEnrollments: 2},
      ]);

      const [name, value] = cookie.split('=');
      await page.context().addCookies([{name, value, url: site.runtime.url}]);
      await openPage(page, site.runtime.url + '/app/flows');
      const welcome = page.getByRole('article', {name: 'Welcome series'});
      const checkout = page.getByRole('article', {name: 'Abandoned checkout'});
      await expect(welcome.getByText(/\b1\b/)).toBeVisible();
      await expect(checkout.getByText(/\b2\b/)).toBeVisible();

      const subject = page.getByLabel('Email subject', {exact: true});
      const html = page.getByRole('textbox', {name: 'Email HTML', exact: true});
      await welcome.getByRole('button', {name: /load/i}).click();
      await page.getByRole('button', {name: 'Welcome email', exact: true}).click();
      await expect(subject).not.toHaveValue('');
      await subject.fill('Welcome to the garden club');
      await expect(subject).toHaveValue('Welcome to the garden club');

      await checkout.getByRole('button', {name: /load/i}).click();
      expect(await readDrafts()).toEqual([]);
      const draftName = 'Garden shop checkout reminders';
      const editedSubject = 'Your garden supplies are still in your cart';
      const editedPreheader = 'Your picks are ready when you are';
      const editedBody = '<p>Come back when you’re ready to finish checking out.</p>';
      const preheader = page.getByLabel('Email preheader', {exact: true});
      const goal = page.getByRole('combobox', {name: 'Goal event', exact: true});
      const relevance = page.getByLabel('Relevance window (days)', {exact: true});
      const reminder = page.getByRole('button', {name: 'Checkout reminder', exact: true});
      const followUpWait = page.getByRole('button', {name: 'Wait before the follow-up', exact: true});
      const wait = page.getByLabel('Wait (hours)', {exact: true});
      await expect(goal).toHaveValue('order');
      await expect(relevance).toHaveValue('7');
      await page.getByLabel('Flow name', {exact: true}).fill(draftName);
      await reminder.click();
      await subject.fill(editedSubject);
      await preheader.fill(editedPreheader);
      await html.fill(editedBody);
      await followUpWait.click();
      await wait.fill('36');
      const saveDraft = page.getByRole('button', {name: 'Save draft revision', exact: true});
      const response = page.waitForResponse(result => result.url() === site.runtime.url + '/api/flow-drafts' && result.request().method() === 'POST');
      await saveDraft.click();
      const saved = await response;
      expect(saved.status()).toBe(201);
      const {revisionId, state} = await saved.json();
      expect(state).toBe('draft');
      await expect(saveDraft).toBeEnabled();

      await reloadPage(page);
      await page.getByRole('combobox', {name: 'Saved revision', exact: true}).selectOption(revisionId);
      await expect(page.getByLabel('Flow name', {exact: true})).toHaveValue(draftName);
      await expect(goal).toHaveValue('order');
      await expect(relevance).toHaveValue('7');
      await reminder.click();
      await expect(subject).toHaveValue(editedSubject);
      await expect(preheader).toHaveValue(editedPreheader);
      await expect(html).toHaveValue(editedBody);
      await followUpWait.click();
      await expect(wait).toHaveValue('36');
      const [draft] = await readDrafts();
      expect(draft.graph.nodes.filter(node => node.kind === 'email').map(node => node.email)).toEqual([
        expect.objectContaining({subject: editedSubject, preheader: editedPreheader, html: editedBody}),
        expect.objectContaining({subject: expect.stringMatching(/\S/), html: expect.stringMatching(/\S/)}),
        expect.objectContaining({subject: expect.stringMatching(/\S/), html: expect.stringMatching(/\S/)}),
      ]);
      expect(await readStarters()).toEqual(starters);
      expect(await noDelivery()).toEqual([{enrollments: 0, recipients: 0, dispatches: 0}]);
      expect(edge.sends).toHaveLength(providerSends);

      const other = await installation(edge, eventSigner(), {origin: 'https://other.example.test'});
      try {
        const otherCookie = await other.open();
        const {starters: otherStarters} = await json(await other.call(libraryPath, {cookie: otherCookie}), 200);
        expect(otherStarters).toMatchObject([
          {id: 'welcome', weeklyEnrollments: 0},
          {id: 'abandoned-checkout', weeklyEnrollments: 0},
        ]);
        expect((await json(await other.call('/api/flow-drafts', {cookie: otherCookie}), 200)).revisions).toEqual([]);
      } finally {
        await other.runtime.close();
      }
    } finally {
      await site.runtime.close();
    }
  } finally {
    await edge.close();
  }
});
