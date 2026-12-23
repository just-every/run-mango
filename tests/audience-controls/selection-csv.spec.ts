import { expect, test } from '@playwright/test';
import { encodeCsv } from '../../src/core/features/audience/csv';
import { selectionHeaders, selectionPropertyEncoding } from '../../src/core/features/audience/selection-csv';
import { bulkFixture } from './bulk-fixture';

test('[CONT-010][CONT-014][CONT-022] selected CSV import preserves typed properties and reports dropped fields', async () => {
  const destination = await bulkFixture();
  try {
    const definitions = [
      {key:'interests', label:'Interests', type:'list', options:['Leave; accommodations', 'Workplace policies']},
      {key:'budget', label:'Budget', type:'money'},
      {key:'active', label:'Active', type:'boolean'},
      {key:'rate', label:'Rate', type:'number'},
      {key:'note', label:'Note', type:'text'},
    ];
    for (const definition of definitions) await destination.json('/api/settings/properties', definition);

    const fields = { interests:['Leave; accommodations', 'Workplace policies'], budget:-123456, active:false, rate:1e-7, note:'' };
    const csv = encodeCsv([
      [...selectionHeaders, ...[...Object.keys(fields), 'unregistered'].map(key => `property:${key}`), selectionPropertyEncoding],
      ['source-contact', 'Casey Reader', 'casey@example.test', '+14165550122', 'pending', 'subscribed',
        ...Object.values(fields).map(value => JSON.stringify(value)), '"retained at source"', '1'],
      ['source-restricted', 'Restricted Reader', 'restricted@example.test', '+14165550125', 'suppressed', 'unsubscribed',
        '', '', '', '', '', '', '1'],
      ['source-multiple', 'Multiple Phones', 'multiple@example.test', '+14165550123; +14165550124', 'suppressed', 'non-subscribed',
        '', '', '', '', '', '', '1'],
    ]);
    const file = {name:'selection.csv', preset:'csv-non-subscribed', csv};
    const review = () => destination.json('/api/audience/import-preview', {files:[file]});
    const preview = await review();
    expect(preview.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining('Contact ID is not imported'),
      expect.stringContaining('"email marketing status" carries no original consent evidence'),
      expect.stringContaining('"sms marketing status" carries no original consent evidence'),
      'property_not_found: unregistered; property skipped',
    ]));
    expect(preview.rows.find((row: {email:string}) => row.email === '')?.reason).toContain('Phone contains multiple identities');
    expect(preview.columns[0].mapping).toMatchObject({display_name:'Name', 'property:interests':'property:interests'});
    const imported = await destination.json('/api/audience/imports', {fingerprint:preview.fingerprint});
    expect(imported.job.state).toBe('completed');
    const {contacts} = await destination.json('/api/audience');
    expect(contacts).toHaveLength(2);
    const casey = contacts.find((contact: {email:string}) => contact.email === 'casey@example.test');
    expect(casey).toMatchObject({displayName:'Casey Reader', emailStatus:'non-subscribed', smsStatus:'non-subscribed'});
    expect(casey.id).not.toBe('source-contact');
    expect(contacts.find((contact: {email:string}) => contact.email === 'restricted@example.test'))
      .toMatchObject({emailStatus:'suppressed', smsStatus:'unsubscribed'});
    const contact = await destination.json(`/api/contacts/${casey.id}`);
    expect(contact.profile.properties).toMatchObject(fields);
    expect(contact.consent).toEqual([]);
    expect((await review()).fingerprint).toBe(preview.fingerprint);

    const legacyCsv = encodeCsv([
      [...selectionHeaders, 'property:interests', 'property:note'],
      ['legacy-id', 'Legacy Reader', 'legacy@example.test', '', 'non-subscribed', 'non-subscribed',
        'Leave; accommodations; Workplace policies', ''],
    ]);
    const legacy = await destination.json('/api/audience/import-preview', {
      files:[{name:'legacy-selection.csv', csv:legacyCsv, preset:'csv-non-subscribed'}],
    });
    expect(legacy.warnings).toContain('Legacy selection list "interests" may use semicolons in option labels. Re-export it to import this property.');

    // A review withdrawn after its start has read it, as one job and as a stream of pages: nothing of it is laid ready or published.
    const db = destination.f.db, reviews = ['audience_import_plan_chunks', 'audience_import_plan_contacts', 'audience_import_plans'];
    const count = async (sql: string) => (await db.prepare(`SELECT count(*) n FROM ${sql}`).first<{n:number}>())!.n;
    const attestation = {typedSource:'', answers:{brand:'yes', category:'yes', frequency:'yes', jurisdiction:'yes', wording:'yes', notPurchased:'yes'}};
    await db.prepare(`CREATE TRIGGER withdrawn_meanwhile AFTER INSERT ON consent_attestations BEGIN ${reviews.map(table => `DELETE FROM ${table};`).join(' ')} END`).run();
    for (const size of [3, 300]) {
      const name = `withdrawn-${size}.csv`, csv = ['email,status,subscribed_at', ...Array.from({length:size}, (_, index) => `withdrawn-${size}-${index}@example.test,active,2026-01-01T00:00:00.000Z`)].join('\n');
      const input = {files:[{name, preset:'beehiiv', csv}], consent:{brandOrLegalSender:'Mango Garden', messageCategory:'newsletter', frequencyDisclosure:'Monthly', destinationJurisdiction:'AU', consentText:'Send me the letter.', consentVersion:'v1'}};
      const [source] = (await destination.json('/api/audience/import-preview', input)).attestationSources;
      const {fingerprint} = await destination.json('/api/audience/import-preview', {...input, attestations:[{...attestation, nonce:crypto.randomUUID(), sourceKey:source.sourceKey, typedSource:source.sourceName}]});
      const started = await destination.call('/api/audience/imports', {fingerprint});
      expect(started.status).toBe(409);
      expect((await started.json() as {detail:string}).detail).toBe('This import was withdrawn before it started, so nobody was imported.');
      expect(await count(`contacts WHERE email LIKE 'withdrawn-%'`)).toBe(0);
      for (const table of ['ik_d1_staging', ...reviews]) expect(await count(table)).toBe(0);
      expect(await count(`(SELECT id FROM ik_jobs WHERE operation_key='${fingerprint}' UNION ALL SELECT id FROM ik_d1_streams WHERE operation_key='${fingerprint}')`)).toBe(0);
    }
  } finally {
    await destination.dispose();
  }
});
