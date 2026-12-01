import {createHash} from 'node:crypto';
import {expect, test} from '@playwright/test';
import {openPage} from '../support/navigation';
import {providerEdge} from './edge';
import {eventSigner} from './sendgrid-events';
import {approve, dispatch, draftCampaign, installation, json, sender, type Installation} from './harness';

const settingsPath = '/api/settings/global-holdout';
const dayMs = 86_400_000;
const utcDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const email = (id: string) => `${id}@example.test`;

async function seedSubscribers(site: Installation, ids: string[], at: number) {
  const rows = ids.map(id => `('${id}','${email(id)}','${id}','subscribed','non-subscribed',${at},${at},${at})`);
  await site.runtime.sql(`INSERT INTO contacts (id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at)
    VALUES ${rows.join(',')}`);
  const selected = ids.map(id => `'${id}'`).join(',');
  await site.runtime.sql(`INSERT INTO contact_email_addresses (id,contact_id,email,channel_status,channel_status_at,created_at,updated_at)
    SELECT id||'-email',id,email,email_status,email_status_at,created_at,updated_at FROM contacts WHERE id IN (${selected})`);
  await site.runtime.sql(`INSERT INTO consent_evidence (id,contact_id,channel,destination,brand_or_legal_sender,message_category,
    frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,occurred_at,
    confirmation_required,confirmed_at,created_at,updated_at)
    SELECT id||'-consent',id,'email',email,'Mango Garden','newsletter','Monthly','AU','hosted-signup-form','Test newsletter',
    'Send me the Mango Garden letter.','v1',created_at,1,created_at,created_at,updated_at FROM contacts WHERE id IN (${selected})`);
}

test('[EXP-004] owners withhold marketing without changing consent and see observed order revenue by cohort', async ({page}) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    await site.control('/_golive/sender-evidence');
    const admin = await site.open('holdout-admin@example.test', 'holdout-admin');
    await json(await site.call('/api/operators/holdout-admin/role', {method: 'PUT', cookie, body: {role: 'admin'}}), 200);
    expect((await site.call(settingsPath, {method: 'PUT', cookie: admin, body: {percentage: 0, endDate: null}})).status).toBe(403);

    const {now} = await site.control('/_golive/clock', {hold: true});
    const endDate = utcDay(now + dayMs);
    expect((await site.call(settingsPath, {method: 'PUT', cookie, body: {percentage: 50, endDate: '2026-02-30'}})).status).toBe(400);
    expect((await site.call(settingsPath, {method: 'PUT', cookie, body: {percentage: 50, endDate: utcDay(now - dayMs)}})).status).toBe(400);
    expect(await json(await site.call(settingsPath, {cookie}), 200)).toEqual({policy: {percentage: 0, endDate: null}});
    const ids = Array.from({length: 64}, (_, index) => `holdout-reader-${index}`);
    await seedSubscribers(site, ids, now - 1000);
    const [cookieName, cookieValue] = cookie.split('=');
    await page.context().addCookies([{name: cookieName, value: cookieValue, url: site.runtime.url}]);
    await openPage(page, site.runtime.url + '/app/settings');
    const settings = page.getByRole('region', {name: 'Marketing holdout'});
    await settings.getByLabel('Holdout percentage').fill('50');
    await settings.getByLabel('End date (UTC)').fill(endDate);
    await settings.getByRole('button', {name: 'Save holdout'}).click();
    await expect(settings.getByRole('status')).toContainText('saved');
    const [{seed, started_at: startedAt}] = await site.rows('SELECT seed, started_at FROM global_holdouts');
    const assignedToHoldout = (id: string) => createHash('sha256').update(`${seed}:${id}`).digest()[0] < 128;
    const held = ids.filter(assignedToHoldout);
    const allowed = ids.filter(id => !assignedToHoldout(id));
    expect(held.length).toBeGreaterThan(1);
    expect(allowed.length).toBeGreaterThan(3);

    // Editing only the end date keeps the cohort and its original measurement start.
    const editedEnd = utcDay(now + 2 * dayMs);
    await json(await site.call(settingsPath, {method: 'PUT', cookie, body: {percentage: 50, endDate: editedEnd}}), 200);
    expect(await site.count('global_holdouts')).toBe(1);
    const late = Array.from({length: 64}, (_, index) => `holdout-late-${index}`).find(assignedToHoldout)!;
    await site.control('/_golive/clock', {advanceMs: 1000});
    await seedSubscribers(site, [late], now + 1000);

    const due = new Date(now + 60_000);
    const campaign = await draftCampaign(site, cookie, 'Holdout letter', [held[0], late, allowed[0], allowed[1]].map(email), due);
    await openPage(page, `${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`);
    const checks = page.waitForResponse(response =>
      response.url().endsWith(`/api/campaigns/${campaign.campaignId}/checks`) && response.request().method() === 'POST',
    {timeout: 60_000});
    await page.getByRole('button', {name: 'Refresh audience and checks'}).click();
    const checked = await checks;
    expect(checked.status(), await checked.text()).toBe(200);
    expect((await checked.json()).exclusions).toContainEqual({reason: 'global-holdout', count: 2});
    await expect(page.getByLabel('Saved audience exclusions').getByText(/Global Holdout/)).toBeVisible({timeout: 30_000});
    await expect(page.getByLabel('Saved audience exclusions').locator('p').filter({hasText: 'Global Holdout'})).toContainText('2');
    await approve(site, cookie, campaign);
    await site.control('/_golive/clock', {advanceMs: 60_000, hold: false});
    const sent = await dispatch(site, campaign.campaignId, due);
    expect(sent.map(row => row.email)).toEqual([email(allowed[0]), email(allowed[1])].sort());
    const marketing = () => edge.sends.filter(send => send.body.headers?.['List-Unsubscribe']).map(send => send.to).sort();
    expect(marketing()).toEqual([email(allowed[0]), email(allowed[1])].sort());
    for (const id of [held[0], late]) {
      const {contact} = await json(await site.call(`/api/contacts/${id}`, {cookie}), 200);
      expect(contact.emailStatus).toBe('subscribed');
    }

    const purchases = [
      ['held', held[0], 11000, 2000, 'USD', startedAt + 1000],
      ['held-repeat', held[0], 1000, 0, 'USD', startedAt + 2000],
      ['allowed', allowed[0], 18000, 0, 'USD', startedAt + 1000],
      ['other-currency', held[0], 9000, 0, 'EUR', startedAt + 1000],
      ['before-start', allowed[0], 7000, 0, 'USD', startedAt - 1000],
      ['late-subscriber', late, 6000, 0, 'USD', startedAt + 1000],
    ] as const;
    await site.runtime.sql(`INSERT INTO commerce_orders (source_record_id,provider_order_id,contact_id,purchased_at,
      gross_amount_minor,reported_refund_minor,currency,qualifying,financial_status,updated_at)
      VALUES ${purchases.map(([id, contact, gross, refund, currency, at]) =>
        `('${id}','${id}','${contact}',${at},${gross},${refund},'${currency}',1,'PAID',${at})`).join(',')}`);
    const readOverview = async () => (await json(await site.call('/api/insights', {cookie}), 200)).overview;
    const {incrementalRevenue, current} = await readOverview();
    expect(current.campaignRevenueUsdMinor).toBe('0');
    const amount = (net: number, count: number) => String(Math.round(net / count));
    expect(incrementalRevenue).toEqual([expect.objectContaining({
      percentage: 50,
      heldOut: {contacts: held.length, netRevenueUsdMinor: '10000', revenuePerContactUsdMinor: amount(10000, held.length)},
      marketingEligible: {contacts: allowed.length, netRevenueUsdMinor: '18000', revenuePerContactUsdMinor: amount(18000, allowed.length)},
    })]);
    await openPage(page, site.runtime.url + '/app/insights');
    const report = page.getByRole('region', {name: 'Incremental revenue'});
    await expect(report.getByRole('row', {name: /^Held out/})).toContainText('USD 100.00');
    await expect(report.getByRole('row', {name: /^Marketing eligible/})).toContainText('USD 180.00');
    await expect(report.getByRole('row', {name: /^Held out/}).getByRole('cell').last())
      .toHaveText(`USD ${(Number(amount(10000, held.length)) / 100).toFixed(2)}`);
    await expect(report.getByRole('row', {name: /^Marketing eligible/}).getByRole('cell').last())
      .toHaveText(`USD ${(Number(amount(18000, allowed.length)) / 100).toFixed(2)}`);

    // Changing contact identity through a merge cannot bypass an active holdout.
    const nextDue = new Date((await site.control('/_golive/clock')).now + 60_000);
    const mergedCampaign = await draftCampaign(site, cookie, 'Before the merge', [email(allowed[2])], nextDue);
    await approve(site, cookie, mergedCampaign);
    await json(await site.call('/api/contacts/merge', {method: 'POST', cookie, body: {
      survivorContactId: allowed[2], mergedContactId: held[0],
    }}), 200);
    const afterMerge = await draftCampaign(site, cookie, 'After the merge', [email(allowed[2]), email(allowed[3])], nextDue);
    const refreshed = await json(await site.call(`/api/campaigns/${afterMerge.campaignId}/checks`, {
      method: 'POST', cookie, body: {revisionId: afterMerge.revisionId},
    }), 200);
    expect(refreshed.exclusions).toContainEqual({reason: 'global-holdout', count: 1});
    await site.control('/_golive/clock', {advanceMs: 61_000});
    expect(await dispatch(site, mergedCampaign.campaignId, nextDue)).toEqual([
      expect.objectContaining({transport_disposition: 'skipped', skip_reason: 'global-holdout'}),
    ]);
    expect((await readOverview()).incrementalRevenue[0]).toMatchObject({
      heldOut: {contacts: held.length - 1, netRevenueUsdMinor: '0'},
      marketingEligible: {contacts: allowed.length - 1, netRevenueUsdMinor: '18000'},
    });

    // A tightening after approval still fences the handoff of an already queued reader.
    const tightenedDue = new Date((await site.control('/_golive/clock')).now + 60_000);
    const queued = await draftCampaign(site, cookie, 'Already approved', [email(allowed[3])], tightenedDue);
    await approve(site, cookie, queued);
    await json(await site.call(settingsPath, {method: 'PUT', cookie, body: {percentage: 100, endDate: editedEnd}}), 200);
    await site.control('/_golive/clock', {advanceMs: 61_000});
    expect(await dispatch(site, queued.campaignId, tightenedDue)).toEqual([
      expect.objectContaining({transport_disposition: 'skipped', skip_reason: 'global-holdout'}),
    ]);
    expect(marketing()).toEqual([email(allowed[0]), email(allowed[1])].sort());

    const expiresAt = Date.parse(editedEnd + 'T00:00:00Z') + dayMs;
    await site.control('/_golive/clock', {advanceMs: expiresAt - (await site.control('/_golive/clock')).now, hold: true});
    expect(await json(await site.call(settingsPath, {cookie}), 200)).toEqual({policy: {percentage: 0, endDate: null}});
    expect((await readOverview()).incrementalRevenue).toHaveLength(2);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
