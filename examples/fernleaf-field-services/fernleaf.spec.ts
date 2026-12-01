import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { productConfig as example } from './config';
import { authoringRuntime } from '../../tests/campaign-authoring/browser-runtime.mjs';
import { localSessionCookieName } from '../../tests/support/local-session';
import { openPage } from '../../tests/support/navigation';
import { parseCsv } from '../../src/core/features/audience/csv';

async function downloadCsv(page: Page, name: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', {name, exact: true}).click(),
  ]);
  return parseCsv(await readFile((await download.path())!, 'utf8'));
}

test('Fernleaf signup, crew ledger and Portland campaign scheduling', async ({page}) => {
  const runtime = await authoringRuntime({suite: 'fernleaf'});
  const {url} = runtime;
  try {
    await openPage(page, url + '/subscribe');
    await expect(page.getByRole('heading', {name: example.readerSignup!.heading})).toBeVisible();
    await expect(page.getByText(example.productName, {exact: true})).toBeVisible();
    await expect(page.getByText(example.readerSignup!.intro)).toBeVisible();
    await expect(page.getByRole('button', {name: 'Request confirmation'})).toHaveCSS('background-color', 'rgb(181, 204, 160)');

    const opened = await page.request.post(url + '/_authoring/open', {headers: {'X-Test-Token': runtime.token}});
    expect(opened.status()).toBe(200);
    const {token} = await opened.json();
    await page.context().addCookies([{name: localSessionCookieName(url), value: token, url}]);
    const headers = {Origin: url};
    const optIn = await page.request.put(url + '/api/settings/opt-in/manual', {headers, data: {mode: 'single'}});
    expect(optIn.status()).toBe(200);

    await openPage(page, url + '/app/settings');
    const definitions = page.getByRole('region', {name: 'Custom property definitions'});
    const [key] = example.audiencePropertyColumns!;
    await definitions.getByLabel('Property key').fill(key);
    await definitions.getByLabel('Property label').fill('Service crew');
    await definitions.getByLabel('Property type').selectOption('list');
    await definitions.getByLabel('Allowed values, separated by semicolons').fill('Eastside; West Hills; Commercial');
    await definitions.getByRole('button', {name: 'Create property'}).click();
    await expect(definitions.getByRole('heading', {name: 'Service crew'})).toBeVisible();

    await openPage(page, url + '/app/audience');
    const form = page.getByRole('region', {name: 'Add a contact by hand'});
    await form.getByLabel('Name', {exact: true}).fill('Taylor Grounds');
    await form.getByLabel('Email', {exact: true}).fill('taylor@example.test');
    await form.getByLabel('Service crew').selectOption('Eastside');
    await form.getByLabel('Where permission was recorded').fill('Signed permission card at spring service visit');
    await form.getByLabel('Email consent wording shown').fill('Send me seasonal grounds care newsletters.');
    await form.getByLabel('Destination jurisdiction').fill('US');
    await form.getByRole('checkbox', {name: /this person gave the email permission/}).check();
    await form.getByRole('button', {name: 'Add contact with permission'}).click();

    const ledger = page.getByRole('table', {name: 'Contacts'});
    await expect(ledger.getByRole('columnheader', {name: 'Service crew'})).toBeVisible();
    const contact = ledger.getByRole('row', {name: /Taylor Grounds/});
    await expect(contact.getByRole('cell', {name: 'Eastside'})).toBeVisible();
    await expect(ledger.getByRole('row', {name: /opted-out/}).getByRole('cell', {name: '—'})).toBeVisible();
    const column = 'property: ' + key;
    const full = await downloadCsv(page, 'Download contacts CSV');
    expect(full.find(row => row.email === 'taylor@example.test')?.[column]).toBe('Eastside');
    expect(full.find(row => row.email === 'opted-out@example.test')?.[column]).toBe('');

    await page.getByText('Search contacts', {exact: true}).click();
    await page.getByLabel('Search by').selectOption('property');
    await page.getByLabel('Property key').fill(key);
    await page.getByLabel('Search value').fill('Eastside');
    await page.getByRole('button', {name: 'Find contacts'}).click();
    await expect(ledger.getByRole('row')).toHaveCount(2);
    await expect(contact.getByRole('cell', {name: 'Eastside'})).toBeVisible();
    await contact.getByRole('checkbox').check();
    await page.getByLabel('Bulk action').selectOption('export');
    await page.getByRole('button', {name: 'Apply to selection'}).click();
    const selected = await downloadCsv(page, 'Download selected contacts CSV');
    expect(selected).toEqual([expect.objectContaining({'email address': 'taylor@example.test', [column]: 'Eastside'})]);

    const draft = await page.request.post(url + '/api/campaigns', {headers, data: {}});
    expect(draft.status()).toBe(201);
    const {campaignId} = await draft.json();
    await openPage(page, url + '/app/campaigns/' + campaignId + '/review');
    await page.getByRole('button', {name: 'Add email step'}).click();
    await expect(page.getByRole('combobox', {name: 'Time zone', exact: true})).toHaveValue(example.storeTimezone);
    await page.getByLabel('Local send date and time', {exact: true}).fill('2032-07-15T08:00');
    await page.getByRole('button', {name: 'Save full draft'}).click();
    await expect.poll(async () => {
      const response = await page.request.get(url + '/api/campaigns/' + campaignId + '/review');
      return (await response.json()).steps;
    }).toMatchObject([{timezone: example.storeTimezone, scheduledAt: '2032-07-15T15:00:00.000Z'}]);
  } finally {
    await runtime.close();
  }
});
