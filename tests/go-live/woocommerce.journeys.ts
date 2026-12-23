import {builtConnectionsSourceJourney} from './built-source-journey';
import {wooPluginJourney, wooBrowserConsent} from './woocommerce-plugin-journey';
import {test, expect} from '@playwright/test';
import {createHmac} from 'node:crypto';
import {providerEdge} from './edge';
import {wooCommerceEdge} from './woocommerce-edge';
import {eventSigner} from './sendgrid-events';
import {installation, json, sender, confirmedContact} from './harness';
import {openPage} from '../support/navigation';

test('[INT-002] WooCommerce owner connection syncs store facts and signed replay preserves identity, consent and failed-operation recovery', async ({page}, info) => {
  const woo = wooCommerceEdge(), edge = await providerEdge({woo: woo.handle, links: {'https://woo.example.test/': {}}});
  const site = await installation(edge, eventSigner(), {networkHosts: ['woo.example.test']});
  try {
    const cookie = await site.open();
    const connection = {url: 'https://woo.example.test/', key: 'synthetic-mango-1', secret: 'synthetic-mango-2', signingSecret: 'synthetic-mango-3', exclusiveSecret: true, pluginEnabled: true};
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    await site.control('/_golive/sender-evidence');
    await confirmedContact(site, edge, cookie, 'woo-reader@example.test', 'Alex Orchard');
    const consentBefore = await site.rows('SELECT * FROM consent_evidence ORDER BY id');
    expect((await site.call('/api/settings/woocommerce', {method: 'PUT', body: connection})).status).toBe(401);
    for (const role of ['admin', 'manager', 'author']) {
      const other = await site.open(role + '@example.test', 'woo-' + role);
      await json(await site.call('/api/operators/woo-' + role + '/role', {method: 'PUT', cookie, body: {role}}), 200);
      expect((await site.call('/api/settings/woocommerce', {method: 'PUT', cookie: other, body: connection})).status).toBe(403);
      expect((await site.call('/api/settings/woocommerce', {method: 'DELETE', cookie: other})).status).toBe(403);
    }
    expect(woo.state.requests).toEqual([]);
    for (const url of ['http://woo.example.test/', 'https://127.0.0.1/', 'https://user:pass@woo.example.test/']) expect((await site.call('/api/settings/woocommerce', {method: 'PUT', cookie, body: {...connection, url}})).status).toBe(400);
    await page.context().addCookies([{name: cookie.split('=')[0], value: cookie.split('=')[1], url: site.runtime.url}]);
    await openPage(page, site.runtime.url + '/app/settings');
    await page.getByLabel('WooCommerce store URL').fill(connection.url);
    await page.getByLabel('Consumer key', {exact: true}).fill(connection.key);
    await page.getByLabel('Consumer secret', {exact: true}).fill(connection.secret);
    await page.getByLabel('WooCommerce webhook secret', {exact: true}).fill(connection.signingSecret);
    await page.getByLabel('Enable the installed Mango WordPress plugin').check();
    await page.getByLabel('This webhook secret is used only for this store’s Mango connection.').check();
    await page.getByRole('button', {name: 'Connect WooCommerce', exact: true}).click();
    await expect(page.locator('#woocommerce [role=status]').filter({hasText: 'Connected to'})).toBeVisible();
    await expect(page.getByLabel('Consumer key', {exact: true})).toHaveValue('');
    const status = await json(await site.call('/api/settings/woocommerce', {cookie}), 200);
    expect(JSON.stringify(status)).not.toContain(connection.key);
    const stored = await site.rows('SELECT * FROM woocommerce_connection');
    for (const secret of [connection.key, connection.secret, connection.signingSecret]) expect(JSON.stringify(stored)).not.toContain(secret);
    const provider = 'woocommerce:' + status.connection.id;
    const queue = async (sourceType: string, runId?: string) => json(await site.call('/api/store/sync', {method: 'POST', cookie, body: {sourceType, runId}}), 202);
    const finished = async (id: string, state = 'completed') => expect.poll(async () => (await site.rows(`SELECT state FROM source_sync_runs WHERE id='${id}'`))[0]?.state, {timeout: 60000}).toBe(state);
    for (const sourceType of ['customer', 'product', 'order', 'refund']) {const run = await queue(sourceType); await finished(run.runId);}
    const records = await site.rows(`SELECT source_type,provider_source_id,occurred_at,payload,contact_id FROM source_records WHERE provider='${provider}' ORDER BY source_type,provider_source_id`);
    expect(records.map(row => row.source_type)).toEqual(['customer', 'order', 'product', 'product', 'refund']);
    expect(records.find(row => row.source_type === 'order')?.occurred_at).toBe(Date.parse('2026-10-20T10:00:00Z'));
    expect(records.find(row => row.source_type === 'refund')?.occurred_at).toBe(Date.parse('2026-10-21T10:00:00Z'));
    expect(new Set(records.filter(row => row.contact_id).map(row => row.contact_id)).size).toBe(1);
    expect(JSON.stringify(records)).not.toContain('never-import-this');
    expect(JSON.parse(records.find(row => row.source_type === 'refund')!.payload)).toMatchObject({amount: '12.00', currency: 'AUD', paymentRefundedViaApi: true});
    expect(await site.rows('SELECT * FROM consent_evidence ORDER BY id')).toEqual(consentBefore);
    expect((await site.rows("SELECT email_status FROM contacts WHERE email='woo-reader@example.test'"))[0].email_status).toBe('subscribed');
    const webhookPath = new URL(status.webhookUrl).pathname;
    const webhook = (body: unknown = {id: 31}, delivery = 'synthetic-mango-4', extra: Record<string, string> = {}) => {
      const raw = JSON.stringify(body);
      return site.call(webhookPath, {method: 'POST', raw, headers: {'Content-Type': 'application/json', 'X-WC-Webhook-Topic': 'order.updated', 'X-WC-Webhook-Source': connection.url,
        'X-WC-Webhook-Delivery-ID': delivery, 'X-WC-Webhook-Signature': createHmac('sha256', connection.signingSecret).update(raw).digest('base64'), ...extra}});
    };
    await json(await webhook(), 204); await json(await webhook(), 204);
    expect(await site.rows(`SELECT source_type,provider_source_id,occurred_at,payload,contact_id FROM source_records WHERE provider='${provider}' ORDER BY source_type,provider_source_id`)).toEqual(records);
    expect(await site.count('commerce_receipts')).toBe(1);
    expect(await site.rows('SELECT gross_amount_minor,reported_refund_minor,currency FROM commerce_orders')).toEqual([{gross_amount_minor: 4800, reported_refund_minor: 1200, currency: 'AUD'}]);
    expect(await site.rows('SELECT amount_minor,currency FROM commerce_refunds')).toEqual([{amount_minor: 1200, currency: 'AUD'}]);
    const sourceIdentities = () => site.rows(`SELECT id,provider,source_type,provider_source_id,contact_id,occurred_at,created_at FROM source_records WHERE provider='${provider}' ORDER BY source_type,provider_source_id`);
    const originalIdentities = await sourceIdentities();
    const originalCustomer = originalIdentities.find(row => row.source_type === 'customer')!;
    const originalRefund = originalIdentities.find(row => row.source_type === 'refund')!;
    const originalOrder = originalIdentities.find(row => row.source_type === 'order')!;
    const contactStates = () => site.rows(`SELECT id,email,email_status,sms_status,email_status_at,sms_status_at FROM contacts WHERE id='${originalCustomer.contact_id}'`);
    const originalContact = await contactStates();
    const originalContactCount = await site.count('contacts');
    // Only the authenticated provider read carries changes; notifications carry the original identity.
    Object.assign(woo.state.customer, {first_name: 'Morgan', last_name: 'Grove', date_modified_gmt: '2026-10-22T11:30:00'});
    const customerUpdate = () => webhook({id: 11}, 'synthetic-mango-10', {'X-WC-Webhook-Topic': 'customer.updated'});
    for (let replay = 0; replay < 2; replay++) {
      await json(await customerUpdate(), 204);
      expect(await sourceIdentities()).toEqual(originalIdentities);
      const [customer] = await site.rows(`SELECT payload,provider_updated_at FROM source_records WHERE id='${originalCustomer.id}'`);
      expect(JSON.parse(customer.payload)).toMatchObject({firstName: 'Morgan', lastName: 'Grove', createdAt: '2026-10-20T10:00:00.000Z', updatedAt: '2026-10-22T11:30:00.000Z'});
      expect(customer.provider_updated_at).toBe(Date.parse('2026-10-22T11:30:00Z'));
      expect(await site.rows(`SELECT display_name FROM contacts WHERE id='${originalCustomer.contact_id}'`)).toEqual([{display_name: 'Morgan Grove'}]);
      expect(await contactStates()).toEqual(originalContact);
      expect(await site.count('contacts')).toBe(originalContactCount);
      expect(await site.rows('SELECT * FROM consent_evidence ORDER BY id')).toEqual(consentBefore);
    }
    Object.assign(woo.state.refund, {amount: '18.50', refunded_payment: false, date_modified_gmt: '2026-10-23T12:45:00'});
    woo.state.refund.line_items[0].quantity = -2;
    woo.state.order.date_modified_gmt = '2026-10-23T12:45:00';
    for (let replay = 0; replay < 2; replay++) {
      await json(await webhook({id: 31}, 'synthetic-mango-11'), 204);
      expect(await sourceIdentities()).toEqual(originalIdentities);
      const [refund] = await site.rows(`SELECT payload,provider_updated_at FROM source_records WHERE id='${originalRefund.id}'`);
      expect(JSON.parse(refund.payload)).toMatchObject({amount: '18.50', currency: 'AUD', paymentRefundedViaApi: false,
        createdAt: '2026-10-21T10:00:00.000Z', updatedAt: '2026-10-23T12:45:00.000Z',
        lines: [{quantity: -2}], total: {shop: {amount: '18.50', currency: 'AUD'}}});
      expect(refund.provider_updated_at).toBe(Date.parse('2026-10-23T12:45:00Z'));
      const [order] = await site.rows(`SELECT payload FROM source_records WHERE id='${originalOrder.id}'`);
      expect(JSON.parse(order.payload)).toMatchObject({refunded: {shop: {amount: '18.50', currency: 'AUD'}},
        refunds: [{id: originalRefund.provider_source_id, amount: '18.50', paymentRefundedViaApi: false}]});
      expect(await site.rows('SELECT provider_refund_id,provider_order_id,source_record_id,contact_id,original_amount_minor,amount_minor,currency,occurred_at FROM commerce_refunds')).toEqual([{
        provider_refund_id: originalRefund.provider_source_id, provider_order_id: originalOrder.provider_source_id,
        source_record_id: originalRefund.id, contact_id: originalCustomer.contact_id, original_amount_minor: 1850,
        amount_minor: 1850, currency: 'AUD', occurred_at: Date.parse('2026-10-21T10:00:00Z'),
      }]);
      expect(await site.rows('SELECT source_record_id,contact_id,gross_amount_minor,reported_refund_minor,currency,purchased_at FROM commerce_orders')).toEqual([{
        source_record_id: originalOrder.id, contact_id: originalCustomer.contact_id, gross_amount_minor: 4800,
        reported_refund_minor: 1850, currency: 'AUD', purchased_at: Date.parse('2026-10-20T10:00:00Z'),
      }]);
      expect(await contactStates()).toEqual(originalContact);
      expect(await site.count('contacts')).toBe(originalContactCount);
      expect(await site.rows('SELECT * FROM consent_evidence ORDER BY id')).toEqual(consentBefore);
    }
    expect(await site.count('commerce_receipts')).toBe(3);
    expect((await webhook({id: 31, changed: true})).status).toBe(409);
    expect((await webhook({id: 31}, 'synthetic-mango-5', {'X-WC-Webhook-Signature': 'invalid'})).status).toBe(401);
    expect((await webhook({id: 31}, 'synthetic-mango-5', {'X-WC-Webhook-Source': 'https://other.example.test/'})).status).toBe(401);
    woo.state.outage = true;
    expect((await webhook({id: 31}, 'synthetic-mango-6')).status).toBe(422);
    expect((await webhook({id: 31}, 'synthetic-mango-6')).status).toBe(422);
    expect((await site.rows("SELECT * FROM source_sync_runs WHERE operation='webhook' AND state='failed'"))).toHaveLength(1);
    expect(JSON.stringify(await site.rows("SELECT last_error FROM source_sync_runs WHERE operation='webhook'"))).not.toContain('never-import-this');
    woo.state.outage = false;
    await json(await webhook({id: 31}, 'synthetic-mango-6'), 204);
    expect((await site.rows("SELECT * FROM source_sync_runs WHERE operation='webhook' AND state='failed'"))).toHaveLength(0);
    const plugin = await wooPluginJourney(site, page, cookie, webhookPath, connection.signingSecret);
    woo.state.order.date_paid_gmt = new Date(Date.now()-1800000).toISOString().replace('Z','');
    // A paid order whose total or refund cannot be read is still a purchase: no checkout reminder, and no amount instead of a zero.
    for (const [delivery, total, refunded] of [['12', '', '18.50'], ['13', '48.00', '1.005']]) {
      woo.state.refund.amount = refunded;
      Object.assign(woo.state.order, {total, date_modified_gmt: new Date().toISOString().replace('Z','')});
      await json(await webhook({id: 31}, 'synthetic-mango-' + delivery), 204);
      await json(await plugin.send({...plugin.event, id: crypto.randomUUID(), checkoutId: crypto.randomUUID()}), 204);
      expect(await site.count('woocommerce_flow_enrollments'), delivery).toBe(1);
      expect(await site.count('commerce_orders')).toBe(0);
    }
    woo.state.refund.amount = '18.50';
    Object.assign(woo.state.order, {total: '48.00', date_modified_gmt: new Date().toISOString().replace('Z','')});
    await json(await webhook({id: 31}, 'synthetic-mango-8'), 204);
    expect(await site.rows('SELECT gross_amount_minor,qualifying FROM commerce_orders')).toEqual([{gross_amount_minor: 4800, qualifying: 1}]);
    await json(await plugin.send({...plugin.event, id: crypto.randomUUID(), checkoutId: crypto.randomUUID()}), 204);
    expect(await site.count('woocommerce_flow_enrollments')).toBe(1);
    woo.state.observations.push(plugin.event);
    const browsing = {version: 1, id: crypto.randomUUID(), kind: 'viewed_product', occurredAt: new Date(Date.now()-60000).toISOString(),
      customerId: '11', products: ['21'], consent: {analytics: true, marketing: true}, gpc: false};
    await json(await plugin.send(browsing), 204);
    const observationRecords = () => site.rows(`SELECT id,source_type,provider_source_id,contact_id,occurred_at,payload FROM source_records WHERE provider='${provider}' AND source_type IN ('cart','browsing-event') ORDER BY source_type,provider_source_id`);
    const originalObservations = await observationRecords();
    expect(originalObservations.filter(row => row.source_type === 'browsing-event')).toEqual([expect.objectContaining({
      provider_source_id: provider + ':browsing-event:' + browsing.id, contact_id: originalCustomer.contact_id,
      occurred_at: Date.parse(browsing.occurredAt),
    })]);
    expect(JSON.parse(originalObservations.find(row => row.source_type === 'browsing-event')!.payload)).toMatchObject({
      eventId: browsing.id, observation: 'viewed_product', lines: [{productId: provider + ':product:21'}],
    });
    await json(await plugin.send(browsing), 204);
    expect(await observationRecords()).toEqual(originalObservations);
    woo.state.observations.push(browsing);
    const cartSync = await queue('cart'); await finished(cartSync.runId);
    const browsingSync = await queue('browsing-event'); await finished(browsingSync.runId);
    expect(await observationRecords()).toEqual(originalObservations);
    for (const sourceType of ['cart', 'browsing-event']) {const run = await queue(sourceType); await finished(run.runId);}
    expect(await observationRecords()).toEqual(originalObservations);
    expect(await site.rows('SELECT * FROM consent_evidence ORDER BY id')).toEqual(consentBefore);
    expect(await site.count('woocommerce_flow_enrollments')).toBe(1);
    // Later store reads cannot undo Mango's native opt-out.
    const contactId = records.find(row => row.source_type === 'customer')!.contact_id;
    await json(await site.call(`/api/contacts/${contactId}/opt-out`, {method: 'POST', cookie, body: {channel: 'email'}}), 200);
    await json(await webhook({id: 31}, 'synthetic-mango-7'), 204);
    await json(await plugin.send({...plugin.event, id: crypto.randomUUID(), checkoutId: crypto.randomUUID(), checkoutStartedAt: new Date(Date.now()-1000).toISOString(), occurredAt: new Date().toISOString()}), 204);
    expect(await site.count('woocommerce_flow_enrollments')).toBe(1);
    expect((await site.rows("SELECT email_status FROM contacts WHERE email='woo-reader@example.test'"))[0].email_status).toBe('unsubscribed');
    expect(await site.rows('SELECT * FROM consent_evidence ORDER BY id')).toEqual(consentBefore);
    const credential = await json(await site.call('/api/settings/integrations', {method: 'POST', cookie, body: {name: 'Store suppression control', scopes: ['contacts:write']}}), 201);
    await json(await site.call('/api/integrations/v1/suppressions', {method: 'POST', headers: {Authorization: 'Bearer ' + credential.token}, body: {email: 'woo-reader@example.test', reason: 'Owner restriction', idempotencyKey: 'synthetic-mango-9'}}), 200);
    expect((await site.rows("SELECT email_status FROM contacts WHERE email='woo-reader@example.test'"))[0].email_status).toBe('suppressed');
    await json(await plugin.send({...plugin.event, id: crypto.randomUUID(), checkoutId: crypto.randomUUID(), checkoutStartedAt: new Date(Date.now()-1000).toISOString(), occurredAt: new Date().toISOString()}), 204);
    expect(await site.count('woocommerce_flow_enrollments')).toBe(1);
    expect(await site.rows('SELECT * FROM consent_evidence ORDER BY id')).toEqual(consentBefore);
    // A later API page failing keeps the last completed source and its cursor.
    woo.state.secondPageFailure = true;
    const failed = await queue('product'); await finished(failed.runId, 'failed');
    const last = (await site.rows("SELECT last_successful_at FROM source_syncs WHERE source_type='product'"))[0].last_successful_at;
    expect(last).not.toBeNull();
    woo.state.secondPageFailure = false;
    await queue('product', failed.runId); await finished(failed.runId);
    expect((await site.rows(`SELECT * FROM source_records WHERE provider='${provider}' AND source_type='product'`))).toHaveLength(2);
    // Orders the store wrote oddly are kept with what is known. An amount that cannot be read stays unknown.
    const odd = (id: number, change: Record<string, unknown> = {}) => ({...woo.state.order, id, total: '20.00', refunds: [], ...change});
    woo.state.moreOrders.push(odd(32, {line_items: [{id: 0, product_id: 21, name: 'Unnumbered line', quantity: 1}]}), odd(33, {currency: 'QQQ'}), odd(34, {total: '48.005'}),
      odd(35, {total: ''}), odd(36, {total: '-5.00'}), odd(37, {refunds: [{...woo.state.refund, id: 57, amount: '1.005'}]}));
    for (const sourceType of ['order', 'refund']) {const run = await queue(sourceType); await finished(run.runId);}
    const kept = Object.fromEntries((await site.rows(`SELECT provider_source_id,payload FROM source_records WHERE provider='${provider}' AND source_type='order'`)).map(row => [row.provider_source_id.split(':').at(-1), JSON.parse(row.payload)]));
    expect(kept[32]).toMatchObject({financialStatus: 'PAID', total: {shop: {amount: '20.00', currency: 'AUD'}}, lines: [{id: `${provider}:order:32:line-1`, quantity: 1}]});
    for (const id of [33, 34, 35, 36]) expect(kept[id]).toMatchObject({financialStatus: 'PAID', total: null, received: null, lines: [{productId: provider + ':product:21'}]});
    expect(kept[37]).toMatchObject({financialStatus: 'UNKNOWN', total: {shop: {amount: '20.00'}}, refunded: null, refunds: [{total: null}]});
    expect((await site.rows('SELECT provider_order_id FROM commerce_orders ORDER BY provider_order_id')).map(row => row.provider_order_id)).toEqual([provider + ':order:31', provider + ':order:32']);
    expect(await site.count('commerce_refunds')).toBe(1);
    await json(await site.call('/api/insights/retention', {cookie}), 200);
    for (const width of [1440]) {
      await page.setViewportSize({width, height: 1000});
      await openPage(page, site.runtime.url + '/app/settings');
      await expect(page.locator('#woocommerce')).toContainText(connection.url);
      await page.evaluate(() => {window.scrollTo(0, 0); (document.activeElement as HTMLElement)?.blur();});
      await page.screenshot({path: info.outputPath(`woocommerce-settings-${width}.png`), fullPage: true});
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await openPage(page, site.runtime.url + '/app/store');
      await expect(page.getByRole('article', {name: 'Order sync', exact: true})).toContainText('completed');
      await page.screenshot({path: info.outputPath(`woocommerce-store-${width}.png`), fullPage: true});
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await page.setViewportSize({width: 390, height: 1000});
    await page.screenshot({path: info.outputPath('woocommerce-store-390.png'), fullPage: true});
    await openPage(page, site.runtime.url + '/app/settings');
    await page.screenshot({path: info.outputPath('woocommerce-settings-390.png'), fullPage: true});
    await page.setViewportSize({width: 1440, height: 1000});
    await openPage(page, site.runtime.url + '/app/settings');
    await page.getByRole('button', {name: 'Disconnect WooCommerce', exact: true}).click();
    await expect(page.locator('#woocommerce [role=status]').filter({hasText: 'No WooCommerce connection.'})).toBeVisible();
    await expect(page.getByRole('heading', {name: 'Abandoned-checkout flows', exact: true})).toHaveCount(0);
    expect((await webhook()).status).toBe(409);
    expect((await site.call('/api/store/sync', {method: 'POST', cookie, body: {sourceType: 'order'}})).status).toBe(409);
    expect(await site.count('woocommerce_connection')).toBe(0);
    expect((await site.rows(`SELECT * FROM source_records WHERE provider='${provider}' AND source_type<>'cart'`))).toHaveLength(13);
    expect((await site.rows(`SELECT * FROM source_records WHERE provider='${provider}' AND source_type='cart'`))).toHaveLength(8);
    expect((await site.rows('SELECT state FROM woocommerce_flows'))).toEqual([{state: 'paused'}]);
    await wooBrowserConsent(page);
    expect(woo.state.authorizations.every(value => value === 'Basic ' + Buffer.from(connection.key + ':' + connection.secret).toString('base64'))).toBe(true);
    expect(edge.unexpected).toEqual([]);
    // The cross-connection owner-export proof owns a separate native runtime.
    // Keep it with the built-store journey, outside Shopify's signed-cart budget.
    await builtConnectionsSourceJourney();
  } finally {await site.runtime.close(); await edge.close();}
});
