import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { productConfig as example } from './config';
import { kioskInstallation } from '../../tests/go-live/kiosk-harness';
import { confirmationLink, messagesFor, responseJson } from '../../tests/go-live/resubscribe-support';
import { openPage } from '../../tests/support/navigation';
import { encodeCsv, parseCsv } from '../../src/core/features/audience/csv';

async function downloadCsv(page: Page, name: string) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', {name, exact: true}).click(),
  ]);
  return readFile((await download.path())!, 'utf8');
}

test('Fernleaf signup, crew ledger and Portland campaign scheduling', async ({page}) => {
  const site = await kioskInstallation(false);
  const {runtime, cookie} = site;
  const {url} = runtime;
  const [key] = example.audiencePropertyColumns!;
  const crews = ['Eastside', 'West Hills', 'Commercial'];
  const label = 'Service crew';
  const reader = 'neighbor@example.test';
  const contactEmail = 'taylor@example.test';
  const column = 'property: ' + key;
  let fullCsv: string, selectedCsv: string;
  try {
    const headers = {Origin: url, Cookie: cookie};
    const savedSender = await page.request.put(url + '/api/settings/sender', {headers, data: {
      displayName: example.productName, fromEmail: 'newsletter@example.test',
      replyToEmail: 'reply@example.test', physicalAddress: '123 Test Street, Portland OR 97201',
    }});
    expect(savedSender.status()).toBe(200);

    await page.setExtraHTTPHeaders({'CF-Connecting-IP': '192.0.2.42'});
    await openPage(page, url + '/subscribe');
    await expect(page.getByRole('heading', {name: example.readerSignup!.heading})).toBeVisible();
    await expect(page.getByText(example.readerSignup!.intro)).toBeVisible();
    const accent = example.readerSignup!.accentColor.slice(1).match(/../g)!.map(hex => parseInt(hex, 16));
    const background = `rgb(${accent.join(', ')})`;
    const submit = page.getByRole('button', {name: 'Request confirmation'});
    await expect(submit).toHaveCSS('background-color', background);
    await page.getByRole('textbox', {name: /email address/i}).fill(reader);
    await page.getByRole('checkbox', {name: new RegExp(example.productName)}).check();
    const requested = page.waitForResponse(response => new URL(response.url()).pathname === '/subscribe' && response.request().method() === 'POST');
    await submit.click();
    expect((await requested).status()).toBe(202);
    const pending = await site.rows(`SELECT email_status FROM contacts WHERE email='${reader}'`);
    expect(pending).toEqual([{email_status: 'pending'}]);
    const messages = await messagesFor(site, reader);
    expect(messages).toHaveLength(1);
    await page.goto(confirmationLink(site, messages[0]));
    await expect(page.getByText(example.readerSignup!.confirmationText)).toBeVisible();
    const confirm = page.getByRole('button', {name: 'Confirm subscription'});
    await expect(confirm).toHaveCSS('background-color', background);
    await confirm.click();
    await expect(page.getByRole('heading', {name: 'Subscription confirmed'})).toBeVisible();

    const [name, value] = cookie.split('=');
    await page.context().addCookies([{name, value, url}]);
    const optIn = await page.request.put(url + '/api/settings/opt-in/manual', {headers, data: {mode: 'single'}});
    expect(optIn.status()).toBe(200);

    await openPage(page, url + '/app/settings');
    const definitions = page.getByRole('region', {name: 'Custom property definitions'});
    await definitions.getByLabel('Property key').fill(key);
    await definitions.getByLabel('Property label').fill(label);
    await definitions.getByLabel('Property type').selectOption('list');
    await definitions.getByLabel('Allowed values, separated by semicolons').fill(crews.join('; '));
    await definitions.getByRole('button', {name: 'Create property'}).click();
    await expect(definitions.getByRole('heading', {name: 'Service crew'})).toBeVisible();

    await openPage(page, url + '/app/audience');
    const form = page.getByRole('region', {name: 'Add a contact by hand'});
    await form.getByLabel('Name', {exact: true}).fill('Taylor Grounds');
    await form.getByLabel('Email', {exact: true}).fill(contactEmail);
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
    await expect(form.getByLabel(label)).toHaveValues([]);
    await expect(ledger.getByRole('row', {name: new RegExp(reader)}).getByRole('cell', {name: '—'})).toBeVisible();
    fullCsv = await downloadCsv(page, 'Download contacts CSV');
    const full = parseCsv(fullCsv);
    expect(full.find(row => row.email === contactEmail)?.[column]).toBe('Eastside');
    expect(full.find(row => row.email === reader)?.[column]).toBe('');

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
    selectedCsv = await downloadCsv(page, 'Download selected contacts CSV');
    expect(parseCsv(selectedCsv)).toEqual([expect.objectContaining({'email address': contactEmail, [`property:${key}`]: JSON.stringify(['Eastside'])})]);

    const supportId = 'fernleaf-support';
    await site.control('/_kiosk/open', {id:supportId});
    const assigned = await page.request.put(url + `/api/operators/${supportId}/role`, {headers, data:{role:'support'}});
    expect(assigned.status()).toBe(200);
    const support = await site.control('/_kiosk/open', {id:supportId});
    const maskedHeaders = {Cookie:support.cookie.split(';')[0]};
    const masked = await responseJson(await site.call('/api/audience', undefined, maskedHeaders));
    expect(masked.contacts).toHaveLength(full.length);
    expect(masked).not.toHaveProperty('propertyColumns');
    expect(masked.contacts.every((contact:Record<string,unknown>) => !('propertyValues' in contact))).toBe(true);
    const maskedEntry = await responseJson(await site.call('/api/contacts/consent', undefined, maskedHeaders));
    expect(maskedEntry).not.toHaveProperty('propertyColumns');
    expect((await site.call('/api/audience/search?field=property&property='+key+'&value=Eastside', undefined, maskedHeaders)).status).toBe(403);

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

  for (const [preset,csv,emailStatus] of [['mango',fullCsv,'subscribed'],['csv-non-subscribed',selectedCsv,'non-subscribed']] as const) {
    const target = await kioskInstallation(false);
    try {
      const options = {Cookie:target.cookie,Origin:target.runtime.url};
      const previewImport = (csv:string, preset:string) => target.call('/api/audience/import-preview', {files:[{name:'contacts.csv',csv,preset}]}, options).then(response => responseJson(response));
      const ledger = () => target.call('/api/audience', undefined, options).then(response => responseJson(response));
      expect(await ledger()).toEqual({contacts:[]});
      if (preset === 'mango') {
        const refused = await previewImport(csv, 'csv-non-subscribed');
        expect(refused.rows[0].reason).toContain('Mango audience export');
      } else {
        const missing = await previewImport(csv, preset);
        expect(missing.rows[0].warnings).toContain(`property_not_found: ${key}; property skipped`);
        const [row] = parseCsv(csv);
        const multiplePhones = encodeCsv([Object.keys(row),Object.values({...row,phone:'+15035550101; +15035550102'})]);
        const refused = await previewImport(multiplePhones, preset);
        expect(refused.rows[0].reason).toContain('Phone contains multiple identities');
      }
      await responseJson(await target.call('/api/settings/properties', {key,label,type:'list',options:crews}, options), 201);
      const preview = await previewImport(csv, preset);
      expect(preview.counts.rejected).toBe(0);
      if (preset === 'csv-non-subscribed') {
        expect(preview.columns[0].mapping['property:'+key]).toBe('property:'+key);
        expect(preview.rows[0].warnings).toContainEqual(expect.stringContaining('Contact ID is not imported'));
        expect(preview.rows[0].warnings).toContainEqual(expect.stringContaining('reports email marketing status as subscribed. The reviewed import uses non-subscribed'));
      } else {
        expect(preview.warnings).toEqual([]);
        const rows = parseCsv(csv);
        const projected = encodeCsv([Object.keys(rows[0]),...rows.map(row => Object.values(
          row.email === contactEmail ? {...row,[column]:'West Hills'} : row,
        ))]);
        const report = await previewImport(projected, preset);
        expect(report.warnings).toContainEqual(expect.stringContaining('Only the ledger value is restored'));
      }
      const {job} = await responseJson(await target.call('/api/audience/imports', {fingerprint:preview.fingerprint}, options));
      expect(job.state).toBe('completed');
      const restored = await ledger();
      const contact = restored.contacts.find((item: {email:string}) => item.email === contactEmail);
      expect(contact).toMatchObject({email: contactEmail, displayName: 'Taylor Grounds', emailStatus});
      expect(restored.propertyValues[contact.id]).toEqual({[key]:'Eastside'});
    } finally {
      await target.runtime.close();
    }
  }
});
