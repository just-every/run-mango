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
      ['source-multiple', 'Multiple Phones', 'multiple@example.test', '+14165550123; +14165550124', 'suppressed', 'non-subscribed',
        '', '', '', '', '', '', '1'],
    ]);
    const file = {name:'selection.csv', preset:'csv-non-subscribed', csv};
    const review = () => destination.json('/api/audience/import-preview', {files:[file]});
    const preview = await review();
    expect(preview.warnings).toEqual(expect.arrayContaining([
      'Column "contact id" is not mapped.',
      expect.stringContaining('"email marketing status" carries no original consent evidence'),
      expect.stringContaining('"sms marketing status" carries no original consent evidence'),
      'property_not_found: unregistered; property skipped',
    ]));
    expect(preview.rows.find((row: {email:string}) => row.email === '')?.reason).toContain('Phone contains multiple identities');
    expect(preview.columns[0].mapping).toMatchObject({display_name:'Name', 'property:interests':'property:interests'});
    const imported = await destination.json('/api/audience/imports', {fingerprint:preview.fingerprint});
    expect(imported.job.state).toBe('completed');
    const {contacts} = await destination.json('/api/audience');
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).toMatchObject({displayName:'Casey Reader', emailStatus:'non-subscribed', smsStatus:'non-subscribed'});
    expect(contacts[0].id).not.toBe('source-contact');
    const contact = await destination.json(`/api/contacts/${contacts[0].id}`);
    expect(contact.profile.properties).toMatchObject(fields);
    expect(contact.consent).toEqual([]);
    expect((await review()).fingerprint).toBe(preview.fingerprint);
  } finally {
    await destination.dispose();
  }
});
