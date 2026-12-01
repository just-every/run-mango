import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { providerEdge } from '../go-live/edge';
import { json, type Installation } from '../go-live/harness';
import { eventSigner } from '../go-live/sendgrid-events';
import { openPage } from '../support/navigation';
import { consentEvidence, installation } from './support';

const fixture = new URL('./fixtures/klaviyo-garden-newsletter.csv', import.meta.url);
const name = 'klaviyo-garden-newsletter.csv';
const preset = 'klaviyo-list';
const previewPath = '/api/audience/import-preview';
const jobsPath = '/api/audience/imports';

async function apply(site: Installation, cookie: string, fingerprint: string) {
  let { job } = await json(await site.call(jobsPath, { method: 'POST', cookie, body: { fingerprint } }), 200);
  while (['queued', 'applying'].includes(job.state)) {
    ({ job } = await json(await site.call(`${jobsPath}/${job.id}/resume`, { method: 'POST', cookie, body: {} }), 200));
  }
  expect(job.state).toBe('completed');
  return job;
}

test('Klaviyo CSV moves profiles, consent and restrictions into one Mango installation', async ({ page }) => {
  const edge = await providerEdge();
  const signer = eventSigner();
  const site = await installation(edge, signer);
  try {
    const cookie = await site.open();
    const [cookieName, ...cookieValue] = cookie.split('=');
    await page.context().addCookies([{ name: cookieName, value: cookieValue.join('='), url: site.runtime.url }]);
    await openPage(page, site.runtime.url + '/app/audience/import');
    const picker = page.getByLabel('Choose CSV files', { exact: true });
    await expect(picker).toBeEnabled();
    const bytes = await readFile(fixture);
    await picker.setInputFiles({ name, mimeType: 'text/csv', buffer: bytes });
    await page.getByRole('combobox', { name: 'Preset for ' + name, exact: true }).selectOption(preset);
    await page.getByRole('button', { name: 'Preview import', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Source-held consent', exact: true })).toBeVisible();
    await expect(page.getByLabel('Consent evidence counts')).not.toContainText('Incumbent Held');
    expect(await site.count('contacts')).toBe(0);

    const consent = { ...consentEvidence, destinationJurisdiction: 'US' };
    const attestations = [{
      nonce: crypto.randomUUID(), sourceKey: `${preset}:${name}`, typedSource: `Klaviyo — ${name}`,
      answers: { brand: 'yes', category: 'yes', frequency: 'yes', jurisdiction: 'yes', wording: 'yes', notPurchased: 'yes' },
    }];
    const files = [{ name, preset, csv: bytes.toString('utf8'), mapping: { status: 'Status', confirmed_at: 'Profile Created On', sms_status: '' } }];
    const input = { files, consent, attestations };
    const preview = await json(await site.call(previewPath, { method: 'POST', cookie, body: input }), 200);
    expect(preview.columns[0].mapping).toMatchObject({ first_name: '$first_name', last_name: '$last_name', occurred_at: 'Email Marketing Consent Timestamp' });
    expect(preview.counts).toMatchObject({ input: 16, created: 13, rejected: 2, suppressed: 2, unsubscribed: 2 });
    const row = (email: string) => preview.rows.find((item: { email: string }) => item.email === email);
    expect(row('notime@example.test')).toMatchObject({ status: 'non-subscribed', warnings: expect.arrayContaining(['source-export-creation-time-missing']) });
    expect(row('profile@example.test').status).toBe('non-subscribed');
    expect(row('remy@example.test')).toMatchObject({ status: 'non-subscribed', warnings: expect.arrayContaining(['outside-attested-jurisdiction']) });
    expect(row('review@example.test').warnings).toEqual(expect.arrayContaining([expect.stringContaining('Unknown source subscription state')]));

    const incomplete = await json(await site.call(previewPath, { method: 'POST', cookie, body: {
      ...input, files: [{ name, preset, csv: 'Email,Email Marketing Consent,Email Marketing Consent Timestamp\nmissing@example.test,Subscribed,2025-05-09 16:15:00' }],
    } }), 200);
    expect(incomplete.rows[0]).toMatchObject({ status: 'non-subscribed', warnings: expect.arrayContaining([expect.stringContaining('Email Suppressions was not exported')]) });

    const remapped = await json(await site.call(previewPath, { method: 'POST', cookie, body: {
      ...input, files: [{
        name, preset, mapping: { email: 'Alternate Email' },
        csv: 'Email,Alternate Email,Email Marketing Consent,Email Marketing Consent Timestamp,Email Suppressions\noriginal@example.test,other@example.test,Subscribed,2025-05-09 16:15:00,',
      }],
    } }), 200);
    expect(remapped.rows[0].reason).toContain('Map the exported Email column');

    const other = await installation(edge, signer, { origin: 'https://other.example.test' });
    try {
      const otherCookie = await other.open('other-owner@example.test');
      const otherReview = await json(await other.call(previewPath, { method: 'POST', cookie: otherCookie, body: {
        files: [{ name: 'other-company.csv', preset: 'csv-non-subscribed', csv: 'Email,First Name\nsara@example.test,Other company' }],
      } }), 200);
      await apply(other, otherCookie, otherReview.fingerprint);

      const job = await apply(site, cookie, preview.fingerprint);
      const report = await site.call(`${jobsPath}/${job.id}/report`, { cookie });
      expect(report.status).toBe(200);
      const reportText = await report.text();
      expect(reportText).toContain('Invalid timestamp: not-a-date');
      expect(reportText).toContain('Email must be a valid address.');
      expect(reportText).toContain('Duplicate destination');

      const contacts = () => site.rows('SELECT id, email, display_name, email_status, sms_status FROM contacts ORDER BY id');
      const imported = await contacts();
      expect(imported).toHaveLength(13);
      expect(imported).toEqual(expect.arrayContaining([
        expect.objectContaining({ email: 'sara@example.test', display_name: 'Sára Díaz, "Núñez"', email_status: 'subscribed' }),
        expect.objectContaining({ email: 'ida@example.test', email_status: 'suppressed' }),
        expect.objectContaining({ email: 'avery@example.test', email_status: 'suppressed' }),
        expect.objectContaining({ email: 'marco@example.test', email_status: 'unsubscribed' }),
        expect.objectContaining({ email: 'visitor@example.test', email_status: 'non-subscribed' }),
        expect.objectContaining({ email: 'meilin@example.test', display_name: '美琳 陈', email_status: 'non-subscribed' }),
        expect.objectContaining({ display_name: 'Nia Shaw', sms_status: 'non-subscribed' }),
        expect.objectContaining({ email: 'lin@example.test', sms_status: 'unsubscribed' }),
      ]));
      const evidence = await site.rows('SELECT destination, occurred_at, confirmed_at FROM consent_evidence ORDER BY destination');
      expect(evidence).toEqual([
        { destination: 'lee@example.test', occurred_at: Date.parse('2025-04-21T10:14:50+02:00'), confirmed_at: null },
        { destination: 'sara@example.test', occurred_at: Date.parse('2025-05-09T16:15:00Z'), confirmed_at: null },
      ]);
      const fields = await site.rows(`SELECT json_extract(h.detail, '$.fields."favorite collection"') AS collection
        FROM contact_history h JOIN contacts c ON h.contact_id=c.id WHERE h.kind='incumbent-profile' AND c.email='sara@example.test'`);
      expect(fields).toEqual([{ collection: 'Citrus, herbs and "heirlooms"' }]);

      const historyCount = await site.count('contact_history');
      const attestationCount = await site.count('consent_attestations');
      const repeated = await json(await site.call(previewPath, { method: 'POST', cookie, body: {
        ...input, attestations: attestations.map(choice => ({ ...choice, nonce: crypto.randomUUID() })),
      } }), 200);
      expect((await apply(site, cookie, repeated.fingerprint)).id).toBe(job.id);
      expect(await contacts()).toEqual(imported);
      expect(await site.count('consent_evidence')).toBe(evidence.length);
      expect(await site.count('contact_history')).toBe(historyCount);
      expect(await site.count('consent_attestations')).toBe(attestationCount);
      expect(edge.sends).toHaveLength(0);

      await json(await other.call(jobsPath, { method: 'POST', cookie: otherCookie, body: { fingerprint: preview.fingerprint } }), 409);
      await json(await other.call(`${jobsPath}/${job.id}`, { cookie: otherCookie }), 404);
      expect(await other.rows('SELECT email, display_name, email_status FROM contacts')).toEqual([
        { email: 'sara@example.test', display_name: 'Other company', email_status: 'non-subscribed' },
      ]);
      expect(await other.count('consent_evidence')).toBe(0);
    } finally {
      await other.runtime.close();
    }
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
