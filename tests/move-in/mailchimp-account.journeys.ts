import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { moveMailchimp } from '../../scripts/move-mailchimp.mjs';
import { providerEdge } from '../go-live/edge';
import { json, sender } from '../go-live/harness';
import { eventSigner } from '../go-live/sendgrid-events';
import { openPage } from '../support/navigation';
import { zip } from './archive';
import { installation, postArchive, record, tableCounts } from './support';

const fixture = (name: string) => new URL('./fixtures/riviere-mailchimp-' + name, import.meta.url);

test('[MOVE-001][MOVE-006] a Mailchimp account ZIP moves through the agent door with a complete receipt and no sends', async ({ page, browser }) => {
  const edge = await providerEdge(), site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', { method: 'PUT', cookie, body: { ...sender, displayName: 'Rivière Outfitters' } }), 200);
    const name = 'riviere-mailchimp-account-export.zip';
    const bytes = await readFile(fixture('account-export.zip'));
    const evidence = JSON.parse(await readFile(fixture('consent.json'), 'utf8'));
    const input = { ...evidence, origin: site.runtime.url, cookie, archive: new File([new Uint8Array(bytes)], name, { type: 'application/zip' }) };
    const before = await tableCounts(site);
    const archived = await readFile(fixture('archived-contacts.csv'));
    // Mailchimp supplies this CSV separately. It must remain inert if bundled by an owner.
    const archivedPreview = await postArchive(site, cookie, '/api/audience/archive-preview',
      zip([{ name: 'archived_members_export.csv', data: archived }]));
    expect(archivedPreview.status).toBe(200);
    expect(archivedPreview.body.summary).toMatchObject({ audience: [],
      kept: [{ kind: 'archived-contacts', files: 1 }], rawCsvCounts: [{ path: 'archived_members_export.csv', rows: 2 }] });
    const dryRun = await moveMailchimp(input);
    expect(await tableCounts(site)).toEqual(before);
    expect(dryRun.preview.alreadyImported).toBeNull();
    const moved = await moveMailchimp({ ...input, apply: true });
    expect(moved.archive.state).toBe('applied');
    expect(moved.repeated).toBe(false);
    const { summary, id } = moved.archive;
    const actual = await site.rows('SELECT email_status AS status,count(*) AS total FROM contacts GROUP BY email_status ORDER BY email_status');
    expect(actual).toEqual([
      { status: 'non-subscribed', total: 70 }, { status: 'subscribed', total: 1024 },
      { status: 'suppressed', total: 30 }, { status: 'unsubscribed', total: 100 },
    ]);
    expect(summary.audience.map(file => [file.status, file.rows, file.created, file.updated, file.duplicatesWithin, file.duplicatesAcross, file.rejected, file.skipped]).sort()).toEqual([
      ['cleaned', 30, 30, 0, 0, 0, 0, 0], ['non-subscribed', 70, 70, 0, 0, 0, 0, 0],
      ['subscribed', 1027, 1024, 0, 1, 1, 1, 0], ['unsubscribed', 100, 100, 0, 0, 0, 0, 0],
    ]);
    expect(summary.content.map(file => [file.kind, file.rows, file.created, file.duplicates])).toEqual([['emails', 51, 50, 1], ['templates', 2, 2, 0]]);
    expect(summary.engagement).toEqual({ rows: 26, imported: 24, dropped: 2, reasons: { 'address-not-in-move-in': 1, 'campaign-not-in-move-in': 1 } });
    expect(await site.count('imported_engagement_facts')).toBe(24);
    expect(await site.count('move_in_contact_history')).toBe(1224);
    expect((await json(await site.call('/api/campaign-templates', { cookie }), 200)).templates.filter(item => item.kind === 'saved')).toHaveLength(2);
    const detail = await json(await site.call(`/api/audience/archives/${id}`, { cookie }), 200);
    expect(detail.content.filter(item => item.kind === 'history')).toHaveLength(50);
    expect(detail.content.filter(item => item.title === 'Trail notice')).toHaveLength(2);
    expect(detail.entries).toHaveLength(summary.archive.entries);
    const bodies = detail.entries.filter(entry => ['campaign-html', 'campaign-text'].includes(entry.part));
    expect(bodies).toHaveLength(97);
    expect(bodies.filter(entry => entry.disposition === 'imported')).toHaveLength(96);
    expect(bodies.filter(entry => entry.disposition !== 'imported').map(entry => entry.path)).toEqual(summary.unmatchedContent);
    expect(await site.rows(`SELECT count(*) AS with_bodies FROM move_in_content
      WHERE archive_id='${id}' AND kind='history' AND html<>'' AND text<>''`)).toEqual([{ with_bodies: 48 }]);
    expect(await site.rows("SELECT count(*) AS invites FROM oa_tokens WHERE kind='invite'")).toEqual([{ invites: 0 }]);
    expect(await site.count('oa_operators')).toBe(before.oa_operators);
    const retained = summary.rawCsvCounts.map(file => [file.path.split('/')[0], file.rows]).sort();
    expect(retained).toEqual([['events', 1], ['reports', 2], ['reports', 48], ['sms', 1]]);
    const report = await site.call(moved.reportPath, { cookie });
    expect(report.status).toBe(200);
    const receipt = await report.text();
    for (const finding of ['address-not-in-move-in', 'campaign-not-in-move-in', 'Rivière route card.svg', 'cccc000001.html', 'No matching HTML or text file']) {
      expect(receipt).toContain(finding);
    }
    expect(receipt).toContain('| audiences/Les lettres de Rivière/subscribed_members_export_a1b2c3.csv | 1028 | CSV row does not have the same number of fields as the header. |');
    expect(receipt).toContain('| reports/granular_activity/email_activity.csv | 26 | address-not-in-move-in |');
    expect(receipt).toContain('| emails/campaigns.csv | 52 | 2 |');

    const people = [
      { n: '0001', name: 'Zoë 李', status: 'subscribed', notes: 'Prefers the printed map, spring edition.\r\nSaid: "Keep the café stop."\r\n' + 'Trail notes and detours. '.repeat(192), zone: 'America/St_Johns' },
      { n: '0002', name: 'Ana María Gonçalves', status: 'subscribed', notes: 'Signed up at the monthly reading.', zone: 'America/Phoenix' },
      { n: '1101', name: 'Sofía O’Donnell', status: 'unsubscribed', notes: 'Market subscription ended.', zone: 'America/Los_Angeles' },
      { n: '1271', name: 'Yuki Hernández', status: 'suppressed', notes: 'Delivery failed.', zone: 'America/Los_Angeles' },
    ];
    const sampleIds: string[] = [];
    const split = cookie.indexOf('=');
    await page.context().addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), url: site.runtime.url }]);
    for (const person of people) {
      const email = `reader-${person.n}@example.com`;
      const [identity] = await site.rows(`SELECT id FROM contacts WHERE email='${email}'`);
      sampleIds.push(identity.id);
      const found = await json(await site.call(`/api/contacts/${identity.id}`, { cookie }), 200);
      expect(found.contact).toMatchObject({ email, displayName: person.name, emailStatus: person.status });
      expect(found.profile.properties).toMatchObject({ notes: person.notes, timezone: person.zone });
      if (person.n === '0001') {
        expect(found.profile.tags).toEqual(expect.arrayContaining(['Retail', 'Édition été']));
        expect(found.profile.properties).toMatchObject({ 'favorite trail': 'Crête du loup', confirm_time: '2026-01-14T08:03:00-03:30' });
        expect(found.timeline.some(event => event.kind === 'imported-click' && Date.parse(event.occurredAt) === Date.parse('2026-11-29T17:03:00Z'))).toBe(true);
      }
      await openPage(page, `${site.runtime.url}/app/audience/${identity.id}`);
      await expect(page.getByRole('heading', { name: person.name, exact: true })).toBeVisible();
      await expect(page.getByRole('region', { name: 'Contact properties' })).toContainText(person.zone);
    }
    const first = detail.content.find(item => item.title.startsWith('Carnet № 1'));
    sampleIds.push(first.id);
    const history = (await json(await site.call(`/api/imported-history/${first.id}`, { cookie }), 200)).record;
    expect(history).toMatchObject({ title: 'Carnet № 1 — Les chemins d’hiver', subject: 'Crête du loup, neige et café', sent_at_source: '2026-01-05 09:15:00 -0800' });
    expect(history.html).toContain('https://example.com/routes/winter');
    expect(history.html).toContain('Old guide PDF');
    expect(history.html).not.toContain('http://example.com/files/guide.pdf');
    expect(history.text).toContain('Bonjour, crête du loup — bring a map.');
    await openPage(page, site.runtime.url + '/app/audience/import');
    await page.getByRole('button', { name: 'Show imported history and templates' }).click();
    await expect(page.getByText(history.title, { exact: true })).toBeVisible();

    const customer = await browser.newContext();
    try {
      const publicPage = await customer.newPage();
      await openPage(publicPage, site.runtime.url + '/subscribe');
      await expect(publicPage.getByRole('textbox', { name: /email/i })).toBeVisible();
      const info = await json(await site.call('/subscribe/info'), 200);
      for (const n of ['0001', '1271']) {
        const response = await site.call('/subscribe', { method: 'POST', headers: { 'CF-Connecting-IP': '192.0.2.200' },
          body: { email: `reader-${n}@example.com`, consent: true, disclosure: info.disclosure } });
        expect(response.status).toBe(202);
      }
      for (const path of [`/api/imported-history/${first.id}`, ...sampleIds.slice(0, 4).map(contact => `/api/contacts/${contact}`)]) {
        expect((await customer.request.get(site.runtime.url + path)).status()).toBe(401);
      }
    } finally { await customer.close(); }

    const stateBeforeRepeat = await tableCounts(site);
    const repeated = await moveMailchimp({ ...input, archive: new File([new Uint8Array(bytes)], 'downloaded-again.zip'), apply: true, attestations: evidence.attestations.map(attestation => ({ ...attestation, nonce: crypto.randomUUID() })) });
    expect(repeated.archive).toEqual(moved.archive);
    expect(repeated.repeated).toBe(true);
    expect(repeated.continuationRequests).toBe(0);
    expect(await tableCounts(site)).toEqual(stateBeforeRepeat);
    for (const table of ['consent_confirmations', 'recipient_steps', 'step_dispatches', 'delivery_facts']) expect(await site.count(table), table).toBe(0);
    expect(edge.sends).toEqual([]);
    expect(edge.unexpected).toEqual([]);
    await record('riviere-counts.json', { archiveId: id, sampleIds, actual, retained, sends: edge.sends.length,
      previewMs: dryRun.previewMs, applyMs: moved.applyMs, continuationRequests: moved.continuationRequests, replayMs: repeated.applyMs + repeated.previewMs });
  } finally { await site.runtime.close(); await edge.close(); }
});
