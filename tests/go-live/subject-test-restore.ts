import { expect } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type providerEdge } from './edge';
import { type eventSigner } from './sendgrid-events';
import { installation, json, type Installation } from './harness';
import { archiveRows, transfer } from './restore';

/** Restore populated experiment records through the native archive routes. */
export async function restoreSubjectTests(source: Installation, cookie: string,
  edge: Awaited<ReturnType<typeof providerEdge>>, signer: ReturnType<typeof eventSigner>) {
  const session = join(source.runtime.directory, 'subject-test-source-session');
  const archive = join(source.runtime.directory, 'subject-test.rer');
  await writeFile(session, cookie, {mode:0o600});
  await transfer(['export','--origin',source.runtime.url,'--session-file',session,'--out',archive]);
  const fields = new Map([
    ['campaign_revisions', ['subject_test_json', 'subject_test_ends_at']],
    ['recipient_steps', ['subject_test_variant']],
    ['step_dispatches', ['subject_test_result_json']],
  ]);
  const experimentRows = async (file: string) => (await archiveRows(file)).filter(row => fields.has(row.table));
  const original = await experimentRows(archive);
  for (const [table, columns] of fields) {
    for (const field of columns) expect(original.some(item => item.table === table && item.row[field] != null), field).toBe(true);
  }

  const target = await installation(edge, signer, {token:source.runtime.token,restore:true,origin:'https://restored-tests.example.test'});
  try {
    const targetSession = join(target.runtime.directory,'subject-test-target-session');
    const targetCookie = await target.open('owner@example.test','restore-experiment-owner');
    await writeFile(targetSession,targetCookie,{mode:0o600});
    expect(await target.count('campaign_revisions')).toBe(0);
    await transfer(['import','--origin',target.runtime.url,'--session-file',targetSession,'--yes','--from',archive]);
    await json(await target.call('/api/operator',{cookie}),401);
    for (const table of fields.keys()) {
      expect(await target.rows(`SELECT * FROM ${table} ORDER BY 1`)).toEqual(await source.rows(`SELECT * FROM ${table} ORDER BY 1`));
    }
    const roundTrip = join(target.runtime.directory,'subject-test-round-trip.rer');
    await transfer(['export','--origin',target.runtime.url,'--session-file',targetSession,'--out',roundTrip]);
    expect(await experimentRows(roundTrip)).toEqual(original);
  } finally {
    await target.runtime.close();
  }
}
