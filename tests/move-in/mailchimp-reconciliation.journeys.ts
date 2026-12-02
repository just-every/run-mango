import { test, expect } from '@playwright/test';
import { providerEdge } from '../go-live/edge';
import { eventSigner } from '../go-live/sendgrid-events';
import { zip } from './archive';
import { drive, installation, importArchive, postArchive, tableCounts } from './support';

test('[MOVE-006] reconcile empty fields, ambiguous campaign metadata and unreadable CSVs', async () => {
  const edge = await providerEdge(), site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    const path = '/api/audience/archive-preview';
    const csv = 'Email Address,First Name\r\nfirst@example.test,"First\r\nreader"\r\n,\r\nlast@example.test,Last\r\n';
    const bytes = zip([
      { name: 'audiences/Letter/unsubscribed.csv', data: csv },
      { name: 'events/contacts.csv', data: csv },
      { name: 'emails/campaigns.csv', data: 'Unique Id,Title,Subject\nknown,Other,Original\n,known,Weekly news\n,known,Weekly news\n' },
      { name: 'emails/campaigns_content/known.html', data: '<p>Only the identified campaign owns this body.</p>' },
    ]);
    const before = await tableCounts(site);
    for (const [name, header] of [['audiences/Letter/subscribed.csv', 'Email Address,First Name'], ['emails/index.csv', 'Title,Subject']]) {
      const bad = zip([{ name, data: header + '\n"one\nunfinished\nrecord' }]);
      const result = await postArchive(site, cookie, path, bad);
      expect.soft([result.status, result.body.code, result.body.entry]).toEqual([400, 'corrupt-entry', name]);
    }
    expect(await tableCounts(site)).toEqual(before);
    const { archive } = await importArchive(site, cookie, bytes);
    expect.soft(archive.summary.audience[0]).toMatchObject({ rows: 3, created: 2, rejected: 1, rejectedRows: [{ row: 3 }] });
    expect.soft(archive.summary.rawCsvCounts).toEqual([{ path: 'events/contacts.csv', rows: 3 }]);
    expect.soft(await site.rows('SELECT title,html FROM move_in_content ORDER BY ordinal')).toEqual([
      { title: 'Other', html: '<p>Only the identified campaign owns this body.</p>' },
      { title: 'known', html: '' }, { title: 'known', html: '' },
    ]);
    expect(await site.count('contacts')).toBe(2);
  } finally { await site.runtime.close(); await edge.close(); }
});

test('[MOVE-001] overlapping audiences keep source tags and topics with the global opt-out', async () => {
  const edge = await providerEdge(), site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    const header = 'Email Address,TAGS,LAST_CHANGED\n';
    const bytes = zip([
      { name: 'audiences/Orchard/subscribed.csv', data: header + 'reader@example.test,"""Summer, east"",""Reading""",2025-06-01 12:00:00' },
      { name: 'audiences/Market/unsubscribed.csv', data: header + 'reader@example.test,Market,2025-08-01 12:00:00' },
    ]);
    await importArchive(site, cookie, bytes);
    const [contact] = await site.rows('SELECT id,email_status FROM contacts');
    expect(contact.email_status).toBe('unsubscribed');
    const detail = await (await site.call('/api/contacts/' + contact.id, { cookie })).json();
    expect.soft(detail.profile.tags.sort()).toEqual(['Market', 'Reading', 'Summer, east']);
    expect(detail.profile.properties).toMatchObject({ 'imported-topic:Orchard': true, 'imported-topic:Market': true });
  } finally { await site.runtime.close(); await edge.close(); }
});

test('[MOVE-006] concurrent starts share one import and erasure withdraws its source from replay', async () => {
  const edge = await providerEdge(), site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    const address = 'reader@example.test';
    const bytes = zip([
      { name: 'audiences/Letter/unsubscribed.csv', data: 'Email Address\n' + address },
      { name: 'reports/' + address + '.csv', data: 'Count\n1' },
    ]);
    const preview = () => postArchive(site, cookie, '/api/audience/archive-preview', bytes);
    const { body: reviewed } = await preview();
    const apply = () => postArchive(site, cookie, '/api/audience/archives', bytes, reviewed.fingerprint);
    const pair = await Promise.all([apply(), apply()]);
    expect.soft(pair.map(r => r.status), JSON.stringify(pair.filter(r => r.status !== 200).map(r => r.body))).toEqual([200, 200]);
    expect.soft(pair.map(r => r.body.repeated).sort()).toEqual([false, true]);
    const { archive } = await importArchive(site, cookie, bytes);
    expect(await site.count('move_in_archives')).toBe(1);
    const priorBytes = zip([{ name: 'Market/unsubscribed.csv', data: 'Email Address,First Name\n' + address + ',Reader' }]);
    const prior = await importArchive(site, cookie, priorBytes);
    expect((await drive(site, cookie, prior.archive.id, 'undo')).archive.state).toBe('undone');
    const [contact] = await site.rows('SELECT id FROM contacts');
    let { receipt } = await (await site.call('/api/contacts/' + contact.id, { method: 'DELETE', cookie })).json();
    while (receipt.state === 'pending') {
      ({ receipt } = await (await site.call('/api/audience/erasures/' + receipt.reference + '/resume', { method: 'POST', cookie })).json());
    }
    expect(receipt.state).toBe('complete');
    const before = await tableCounts(site);
    expect.soft((await preview()).status).toBe(409);
    expect.soft((await apply()).status).toBe(409);
    const priorCustody = await site.rows(`SELECT count(*) AS n FROM move_in_archive_chunks WHERE archive_id='${prior.archive.id}'`);
    expect(priorCustody).toEqual([{ n: 0 }]);
    expect.soft((await postArchive(site, cookie, '/api/audience/archive-preview', priorBytes)).status).toBe(409);
    const report = await site.call('/api/audience/archives/' + archive.id + '/report', { cookie });
    expect(report.status).toBe(200);
    expect.soft(await report.text()).not.toContain(address);
    expect.soft(JSON.stringify(await site.rows('SELECT summary_json FROM move_in_archives'))).not.toContain(address);
    expect.soft(JSON.stringify(await site.rows('SELECT path FROM move_in_archive_entries'))).not.toContain(address);
    expect(await tableCounts(site)).toEqual(before);
    expect(await site.count('contacts')).toBe(0);
  } finally { await site.runtime.close(); await edge.close(); }
});

test('[MOVE-001] the CLI protects its session file and identifies every previewed source', async ({}, info) => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { writeFile, stat, chmod, rm } = await import('node:fs/promises');
  const edge = await providerEdge(), site = await installation(edge, eventSigner());
  const connection = info.outputPath('connection.json');
  try {
    const cookie = await site.open();
    const bytes = zip([{ name: 'Letter/unsubscribed.csv', data: 'Email Address\nreader@example.test' }]);
    const archive = info.outputPath('archive.zip'), evidence = info.outputPath('evidence.json');
    // Check the credential boundary with empty local settings before supplying authority.
    await writeFile(connection, '{}');
    await chmod(connection, 0o644);
    await writeFile(archive, bytes);
    await writeFile(evidence, JSON.stringify({ consent: {}, attestations: [] }));
    const run = () => promisify(execFile)(process.execPath, ['scripts/move-mailchimp.mjs', '--connection', connection, '--archive', archive, '--evidence', evidence]);
    await expect(run()).rejects.toThrow();
    expect.soft((await stat(connection)).mode & 0o077).toBe(0);
    await rm(connection);
    await writeFile(connection, JSON.stringify({ origin: site.runtime.url, cookie }), { mode: 0o600 });
    const result = await run();
    expect(JSON.parse(result.stdout).audience).toMatchObject([{ path: 'Letter/unsubscribed.csv', rows: 1 }]);
    expect(await site.count('contacts')).toBe(0);
  } finally { await rm(connection, { force: true }); await site.runtime.close(); await edge.close(); }
});

test('[MOVE-021] resume the campaign rows reviewed by the previous seed', async () => {
  const edge = await providerEdge(), site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    const bytes = zip([{ name: 'emails/index.csv', data: 'Subject,Unique Id\nFirst edition,shared\nRevised edition,shared\n' }]);
    const { body: reviewed } = await postArchive(site, cookie, '/api/audience/archive-preview', bytes);
    const { body: started } = await postArchive(site, cookie, '/api/audience/archives', bytes, reviewed.fingerprint);
    const { id, summary } = started.archive;
    // The preceding seed distinguished these rows by subject. Restore its
    // durable review at the boundary before the first content continuation.
    delete summary.csvRecordVersion;
    const first = summary.records[0];
    summary.records.push({ ...first, ordinal: 1, sourceRow: 3, title: 'Revised edition', subject: 'Revised edition' });
    Object.assign(summary.content[0], { created: 2, duplicates: 0, duplicateRows: [] });
    await site.runtime.sql(`UPDATE move_in_archives SET content_total=2,summary_json='${JSON.stringify(summary).replaceAll("'", "''")}' WHERE id='${id}'`);
    const step = () => site.call('/api/audience/archives/' + id + '/continue', { cookie, method: 'POST' });
    expect((await step()).status).toBe(200);
    const done = await (await step()).json();
    expect.soft(done.archive.state).toBe('applied');
    expect(await site.rows('SELECT source_row,subject FROM move_in_content ORDER BY ordinal')).toEqual([
      { source_row: 2, subject: 'First edition' }, { source_row: 3, subject: 'Revised edition' },
    ]);
  } finally { await site.runtime.close(); await edge.close(); }
});

test('[MOVE-001] archive authority and replay stay within the installation', async () => {
  const edge = await providerEdge(), signer = eventSigner();
  const a = await installation(edge, signer);
  try {
    const owner = await a.open();
    const bytes = zip([{ name: 'Letter/cleaned.csv', data: 'Email Address\nreader@example.test' }]);
    const { archive } = await importArchive(a, owner, bytes);
    const support = await a.open('support@example.test', 'support');
    expect((await a.call('/api/operators/support/role', { method: 'PUT', cookie: owner, body: { role: 'support' } })).status).toBe(200);
    const path = '/api/audience/archives/' + archive.id;
    const before = await tableCounts(a);
    for (const [session, denied] of [[support, 403], ['', 401]] as const) {
      for (const route of ['/api/audience/archive-preview', '/api/audience/archives']) {
        expect((await postArchive(a, session, route, bytes, 'review')).status).toBe(denied);
      }
      for (const [suffix, method] of [['', 'GET'], ['/report', 'GET'], ['/continue', 'POST'], ['/undo', 'POST']]) {
        expect((await a.call(path + suffix, { cookie: session, method })).status).toBe(denied);
      }
    }
    expect(await tableCounts(a)).toEqual(before);
    const b = await installation(edge, signer);
    try {
      const otherOwner = await b.open();
      expect((await b.call(path + '/report', { cookie: otherOwner })).status).toBe(404);
      const ownImport = await importArchive(b, otherOwner, bytes);
      expect(ownImport.repeated).toBe(false);
      expect(ownImport.archive.id).not.toEqual(archive.id);
      expect(await b.count('contacts')).toBe(1);
      expect(await a.count('contacts')).toBe(1);
    } finally { await b.runtime.close(); }
  } finally { await a.runtime.close(); await edge.close(); }
});
