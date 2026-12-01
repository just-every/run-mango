import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';
import { providerEdge } from '../go-live/edge';
import { draftCampaign, json, sender, type Installation } from '../go-live/harness';
import { eventSigner } from '../go-live/sendgrid-events';
import { openPage } from '../support/navigation';
import { installation } from './support';

const presets = ['brevo-subscribed', 'brevo-blocklisted'];
const fixtures = presets.map(preset => ({
  preset,
  name: preset + '.csv',
  path: fileURLToPath(new URL('./fixtures/' + preset + '.csv', import.meta.url)),
}));
test.use({ timezoneId: 'UTC' });

async function apply(site: Installation, cookie: string, fingerprint: string) {
  const result = await json(await site.call('/api/audience/imports', {
    method: 'POST', cookie, body: { fingerprint },
  }), 200);
  let { job } = result;
  while (['queued', 'applying'].includes(job.state)) {
    ({ job } = await json(await site.call('/api/audience/imports/' + job.id + '/resume', {
      method: 'POST', cookie, body: {},
    }), 200));
  }
  expect(job.state).toBe('completed');
  return job;
}

test('Brevo contact exports preserve profiles and email restrictions within the importing installation', async ({ page }) => {
  const edge = await providerEdge();
  try {
    const signer = eventSigner();
    const site = await installation(edge, signer);
    try {
      const cookie = await site.open();
      const blocklistOnly = await json(await site.call('/api/audience/import-preview', { method: 'POST', cookie, body: {
        files: [
          { name: 'empty.csv', preset: 'brevo-subscribed', csv: 'EMAIL;FIRSTNAME\r\n' },
          { name: 'email-blocklist.csv', preset: 'brevo-blocklisted', csv: 'EMAIL\nrestricted@example.test\n' },
        ],
      } }), 200);
      expect(blocklistOnly.counts).toMatchObject({ input: 1, created: 1, rejected: 0, suppressed: 1 });
      expect(blocklistOnly.attestationSources).toEqual([]);
      const split = cookie.indexOf('=');
      await page.context().addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: site.runtime.url }]);
      await openPage(page, site.runtime.url + '/app/audience/import');
      const upload = page.getByLabel('Choose CSV files', { exact: true });
      await expect(upload).toBeEnabled();
      await upload.setInputFiles(fixtures.map(file => file.path));
      for (const file of fixtures) {
        await page.getByLabel('Preset for ' + file.name, { exact: true }).selectOption(file.preset);
      }
      for (const [label, value] of [
        ['Brand or legal sender', 'Mango Garden'], ['Disclosed frequency', 'Monthly'],
        ['Destination jurisdiction', 'AU'], ['Consent version', 'garden-2026'],
        ['Original consent text', 'Send the monthly garden letter.'],
      ]) {
        await page.getByRole('textbox', { name: new RegExp('^' + label) }).fill(value);
      }
      await page.getByRole('combobox', { name: 'Message category', exact: true }).selectOption('newsletter');

      const preview = async (button: string) => {
        const response = page.waitForResponse(result =>
          new URL(result.url()).pathname === '/api/audience/import-preview' && result.request().method() === 'POST'
        );
        await page.getByRole('button', { name: button, exact: true }).click();
        const result = await response;
        expect(result.status(), await result.text()).toBe(200);
        return { review: await result.json(), input: result.request().postDataJSON() };
      };

      const initial = (await preview('Preview import')).review;
      expect(initial.counts).toMatchObject({ input: 16, created: 11, updated: 0, rejected: 3, suppressed: 3, unsubscribed: 1 });
      expect(initial.evidenceKinds['incumbent-held']).toBeUndefined();
      expect(initial.columns).toMatchObject(fixtures.map(({ name }) => ({
        name, mapping: { email: 'EMAIL', first_name: 'FIRSTNAME', last_name: 'LASTNAME' },
      })));
      expect(initial.rows.find(row => row.email === 'clara@example.test')).toMatchObject({ status: 'non-subscribed' });
      expect(page.getByLabel('Email in ' + fixtures[0].name, { exact: true })).toHaveCount(0);
      expect(initial.warnings.filter(warning => warning.includes('Duplicate destination'))).toHaveLength(2);
      expect(initial.warnings.filter(warning => warning.includes('kept in the source CSV only'))).toHaveLength(2);
      expect(initial.rows.filter(row => row.reason)).toEqual(expect.arrayContaining([
        expect.objectContaining({ row: 5, reason: expect.stringContaining('Brevo EMAIL column') }),
        expect.objectContaining({ row: 6, reason: expect.stringContaining('valid address') }),
        expect.objectContaining({ row: 14, reason: expect.stringContaining('number of fields') }),
      ]));
      expect(await site.count('contacts')).toBe(0);

      const subscribedName = 'Brevo (filtered to Subscribed) — ' + fixtures[0].name;
      const attestation = page.getByRole('group', { name: subscribedName, exact: true });
      await expect(attestation).toBeVisible();
      for (const radio of await attestation.getByRole('radio', { name: 'I attest', exact: true }).all()) {
        await radio.check();
      }
      await attestation.getByLabel('Type the source name to confirm: ' + subscribedName).fill(subscribedName);
      const exportTime = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 16);
      await attestation.getByLabel('Export creation time', { exact: false }).fill(exportTime);
      const { review, input } = await preview('Preview import');
      expect(review.attestationSources).toEqual([expect.objectContaining({ sourceName: subscribedName, accepted: true })]);
      const clara = review.rows.find(row => row.email === 'clara@example.test');
      expect(clara.incumbent).toMatchObject({
        evidenceAt: Date.parse(exportTime + 'Z'), timeQuality: 'time-unknown',
      });

      const started = page.waitForResponse(result =>
        new URL(result.url()).pathname === '/api/audience/imports' && result.request().method() === 'POST'
      );
      await page.getByRole('button', { name: /^Start import/ }).click();
      const startedResponse = await started;
      expect(startedResponse.status(), await startedResponse.text()).toBe(200);
      const { job } = await startedResponse.json();
      await expect(page.getByText('completed', { exact: true }).last()).toBeVisible();
      const contacts = await site.rows('SELECT email,display_name,email_status FROM contacts ORDER BY email');
      expect(contacts).toHaveLength(11);
      expect(contacts).toEqual(expect.arrayContaining([
        { email: 'clara@example.test', display_name: 'Clara Díaz, Jr.', email_status: 'subscribed' },
        { email: 'dup@example.test', display_name: 'Marina Chen', email_status: 'subscribed' },
        { email: 'blank-name@example.test', display_name: 'blank-name@example.test', email_status: 'subscribed' },
        { email: 'both@example.test', display_name: 'Andrés Silva', email_status: 'suppressed' },
        { email: 'blocked@example.test', display_name: 'Zoë O’Sullivan', email_status: 'suppressed' },
        { email: 'arjun@example.test', display_name: 'Arjun Patel', email_status: 'suppressed' },
        { email: 'timezone@example.test', display_name: 'Noor Khan', email_status: 'non-subscribed' },
        { email: 'sam@example.test', display_name: 'Sam Rivera', email_status: 'unsubscribed' },
      ]));
      expect(await site.count('contact_phones')).toBe(0);
      const history = await site.rows(`SELECT email,detail FROM contact_history JOIN contacts ON contacts.id=contact_history.contact_id
        WHERE kind='incumbent-profile' AND email IN ('clara@example.test','both@example.test') ORDER BY email`);
      expect(JSON.parse(history[0].detail).fields.organization).toBe('Finca Sur; semillas');
      expect(JSON.parse(history[1].detail).fields).toMatchObject({
        birthday: '1988-05-04', organization: 'Plants, "Actually"',
        'last changed': '2026-09-11 13:20:45', 'creation date': '2025-07-18 09:01:12',
        sms: '+61491570002', __mango_csv_encoding: 'mango-apostrophe-v1', __parse_error: "'original note",
      });
      const report = await site.call('/api/audience/imports/' + job.id + '/report', { cookie });
      expect(report.status).toBe(200);
      const reconciliation = await report.text();
      expect(reconciliation).toContain('CSV row does not have the same number of fields as the header.');
      expect(reconciliation).toContain('Brevo attributes from this duplicate row were kept in the source CSV only.');
      expect(reconciliation).toContain('Suppressed: 3. Unsubscribed: 1.');
      expect(reconciliation).toContain(`| time-unknown | ${clara.incumbent.id} | 6 |`);

      const reupload = {
        ...input,
        files: input.files.map(({ mapping, ...file }) => ({ ...file, mapping: { email: 'ORGANIZATION', phone: 'SMS', last_changed: 'LAST CHANGED' } })),
        attestations: input.attestations.map(attestation => ({ ...attestation, nonce: crypto.randomUUID() })),
      };
      const replay = await json(await site.call('/api/audience/import-preview', { method: 'POST', cookie, body: reupload }), 200);
      expect(replay.fingerprint).toBe(review.fingerprint);
      const historyCount = await site.count('contact_history');
      expect((await apply(site, cookie, replay.fingerprint)).id).toBe(job.id);
      expect(await site.rows('SELECT email,display_name,email_status FROM contacts ORDER BY email')).toEqual(contacts);
      expect(await site.count('contact_history')).toBe(historyCount);

      expect(edge.sends.length).toBe(0);
      await json(await site.call('/api/settings/sender', { method: 'PUT', cookie, body: sender }), 200);
      await site.control('/_golive/sender-evidence');
      const diagnosticCount = edge.sends.length;
      const campaign = await draftCampaign(site, cookie, 'Brevo audience review', [
        'clara@example.test', 'both@example.test', 'arjun@example.test', 'timezone@example.test', 'sam@example.test',
      ], new Date(Date.now() + 3600000));
      const audience = await json(await site.call(`/api/campaigns/${campaign.campaignId}/checks`, {
        method: 'POST', cookie, body: { revisionId: campaign.revisionId },
      }), 200);
      expect(audience, JSON.stringify(audience.exclusions)).toMatchObject({
        candidateCount: 5, eligibleCount: 1, incumbentHeldCount: 1, noHistoryCount: 1,
      });

      const other = await installation(edge, signer);
      try {
        const otherCookie = await other.open('other-owner@example.test', 'other-owner');
        const ownReview = await json(await other.call('/api/audience/import-preview', {
          method: 'POST', cookie: otherCookie,
          body: { files: [{ name: 'own-list.csv', preset: 'csv-non-subscribed', csv: 'Email,First name\nboth@example.test,Other company\n' }] },
        }), 200);
        await apply(other, otherCookie, ownReview.fingerprint);
        expect((await other.call('/api/audience/imports', {
          method: 'POST', cookie: otherCookie, body: { fingerprint: review.fingerprint },
        })).status).toBe(409);
        expect((await other.call('/api/audience/imports/' + job.id + '/report', { cookie: otherCookie })).status).toBe(409);
        expect(await other.rows('SELECT email,display_name,email_status FROM contacts')).toEqual([
          { email: 'both@example.test', display_name: 'Other company', email_status: 'non-subscribed' },
        ]);
        expect(await other.count('contact_suppressions')).toBe(0);
      } finally {
        await other.runtime.close();
      }
      expect(edge.sends.length).toBe(diagnosticCount);
    } finally {
      await site.runtime.close();
    }
  } finally {
    await edge.close();
  }
});
