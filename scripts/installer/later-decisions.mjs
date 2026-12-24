import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runnerImport } from 'vite';
import { refuse, RerError } from '@runeditrun/rer/errors';
import { sha256 } from '../../src/vendor/base/portability/index.mjs';
import { mergeJournal } from '../../src/vendor/base/portability/journal.mjs';
import { archiveRecords } from './transfer-archive.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const stopped = ['unsubscribed', 'suppressed'];
const wanted = ['contacts', 'contact_email_addresses', 'contact_phones', 'contact_merges', 'lifecycle_audit_entries',
  'audience_portable_hashes', 'surviving_opt_outs', 'reader_stops', 'contact_suppressions', 'subscriber_topic_opt_outs', 'subscriber_preferences',
  'consent_attestations', 'commerce_privacy_controls', 'customer_reasons', 'integration_credentials', 'agent_door_agents', 'contact_history'];
/** Where a stop was said, when it was said to another tool of the company. Nothing else of anybody's history is read. */
const saidElsewhere = row => row.id.startsWith('said-elsewhere:');

/** Reads and authenticates a whole archive, keeping only the rows that say who left, stopped or was blocked. */
async function decisions(path) {
  const rows = Object.fromEntries(wanted.map(name => [name, []]));
  let manifest;
  for await (const record of archiveRecords(path)) {
    if (record.kind === 'manifest') manifest = record;
    else if (record.kind === 'part') for (const item of record.items)
      if (item.kind === 'row' && (item.table !== 'contact_history' || saidElsewhere(item.row))) rows[item.table]?.push(item.row);
  }
  return { manifest, rows };
}
const erasures = rows => rows.lifecycle_audit_entries.filter(row => row.entity_type === 'contact' && row.action === 'erased').map(row => row.id);

/** True when the later backup ended a permission or a limit that carryStops below does not repeat, so the older
 * backup would bring it back. A merged person is compared with the contact they became. */
export function endsMore(before, after) {
  const by = (rows, key) => new Map(rows.map(row => [row[key], row]));
  const contacts = by(after.contacts, 'id'), merges = by(after.contact_merges, 'merged_contact_id');
  const became = id => {
    for (const seen = new Set(); !contacts.has(id) && merges.has(id) && !seen.has(id); id = merges.get(id).survivor_contact_id) seen.add(id);
    return id;
  };
  const present = row => contacts.has(became(row.contact_id ?? row.id));
  const ended = (table, column) => {
    const later = by(after[table], 'id');
    return before[table].some(row => row[column] == null && (!later.has(row.id) || later.get(row.id)[column] != null));
  };
  if (ended('consent_attestations', 'revoked_at') || ended('customer_reasons', 'withdrawn_at')) return true;

  for (const [channel, table, address] of [['email', 'contact_email_addresses', 'email'], ['sms', 'contact_phones', 'phone_e164']]) {
    const later = by(after[table], address), own = Map.groupBy(before[table], row => row.contact_id);
    // An address the reader moved away from, or one that lost its permission without a stop.
    if (before[table].some(row => present(row) && row.channel_status === 'subscribed' && !['subscribed', ...stopped].includes(later.get(row[address])?.channel_status))) return true;
    for (const row of before.contacts) {
      if (row[`${channel}_status`] !== 'subscribed' || !present(row)) continue;
      const now = contacts.get(became(row.id)), status = now[`${channel}_status`];
      const carried = (now.id === row.id && stopped.includes(status)) || (own.get(row.id) ?? []).some(item => stopped.includes(later.get(item[address])?.channel_status));
      if (carried) continue;
      if (status !== 'subscribed' || (channel === 'email' && now.id === row.id && now.email !== row.email)) return true;
    }
  }

  const shop = by(after.commerce_privacy_controls, 'contact_id'), shopBefore = by(before.commerce_privacy_controls, 'contact_id');
  const pace = by(after.subscriber_preferences, 'contact_id'), paceBefore = by(before.subscriber_preferences, 'contact_id');
  const topic = row => JSON.stringify([row.contact_id, row.sender, row.topic]), topics = new Set(before.subscriber_topic_opt_outs.map(topic));
  const left = Map.groupBy(after.subscriber_topic_opt_outs, row => row.contact_id);
  return before.contacts.some(({ id }) => {
    const now = became(id);
    if (!contacts.has(now)) return false;
    if ((shop.get(now)?.revoked_at ?? 0) > (shopBefore.get(id)?.revoked_at ?? 0)) return true;
    // carryStops finds these two by the contact's own id.
    return now !== id && ((pace.get(now)?.updated_at ?? 0) > (paceBefore.get(id)?.updated_at ?? 0)
      || (left.get(now) ?? []).some(row => !topics.has(topic({ ...row, contact_id: id }))));
  });
}

/** What a later backup of the same installation decided after this one was made. Refuses before anything is written. */
export async function laterDecisions(path, journal, policy) {
  const [before, after] = await Promise.all([decisions(path), decisions(journal)]);
  if (after.manifest.sourceIdentity !== before.manifest.sourceIdentity || after.manifest.product !== before.manifest.product)
    throw refuse('--journal needs a later backup of the same installation. This one comes from another. Nothing was restored.');
  if (after.manifest.epoch < before.manifest.epoch || !(after.manifest.exportedAt > before.manifest.exportedAt))
    throw refuse(`--journal needs a backup made after the one you restore. This one is from ${after.manifest.exportedAt}, the other from ${before.manifest.exportedAt}. Nothing was restored.`);
  // Stops are kept under this installation's private salt: with another one they would match nobody.
  const authority = await sha256(await policy.extraPayloads['mango-private-authority'].produce());
  if (after.manifest.payloads.find(entry => entry.name === 'mango-private-authority')?.sha256 !== authority)
    throw refuse('The --journal backup was made with other private settings than this .dev.vars. Nothing was restored.');
  const kept = new Set([...after.rows.contacts.map(row => row.id), ...after.rows.contact_merges.map(row => row.merged_contact_id)]);
  const deleted = before.rows.contacts.map(row => row.id).filter(id => !kept.has(id));
  const known = new Set(erasures(before.rows)), recorded = erasures(after.rows).filter(id => !known.has(id)).length;
  // Contacts leave only by deletion, which is always recorded. Never repeat a loss as if it were one.
  if (deleted.length > recorded)
    throw refuse(`The --journal backup lacks ${deleted.length} contacts of the backup you restore, but records only ${recorded} deletions since. It may have lost contacts itself. Choose another later backup. Nothing was restored.`);
  if (endsMore(before.rows, after.rows))
    throw refuse('Since the backup you restore, a permission was taken back, a reader changed address or a merged reader stopped. The older backup would undo that. Restore the later backup alone, into a new empty copy: rer import --input LATER --yes. Nothing was restored.');
  return { deleted, rows: after.rows, manifest: after.manifest };
}

const quote = name => `"${name}"`;
async function writeAll(db, statements) {
  for (let index = 0; index < statements.length; index += 50) await db.batch(statements.slice(index, index + 50));
}

/** Whoever told another tool or the mail relay to stop is kept with the address they did it for, so the company's tools
 * can still be told. Mango may have met them, or their new address, only after the older backup. They come back stopped,
 * with nothing else. */
async function keepSaidElsewhere(db, salt, rows) {
  const told = new Set(rows.contact_history.map(row => row.id));
  const taken = new Set(rows.surviving_opt_outs.flatMap(row => row.channel === 'email'
    && (row.reason === 'company-stop' || told.has(`said-elsewhere:${row.destination_hash}:${row.occurred_at}`)) ? [row.destination_hash] : []));
  if (!taken.size) return;
  const people = new Map(rows.contacts.map(row => [row.id, row]));
  // A person's main address first, so that one stays their main address.
  const addresses = rows.contact_email_addresses.toSorted((a, b) => (people.get(b.contact_id)?.email === b.email) - (people.get(a.contact_id)?.email === a.email));
  const statements = [];
  for (const row of addresses) {
    const person = people.get(row.contact_id);
    if (!person || !taken.has(await sha256(`${salt}:${row.email}`))) continue;
    const status = row.channel_status === 'suppressed' ? 'suppressed' : 'unsubscribed';
    statements.push(
      db.prepare(`INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at) SELECT ?1,?2,?3,?4,'non-subscribed',?5,?6,?7
        WHERE NOT EXISTS(SELECT 1 FROM contact_email_addresses WHERE email=?2) ON CONFLICT DO NOTHING`)
        .bind(person.id, row.email, person.display_name, status, row.channel_status_at, person.created_at, person.updated_at),
      db.prepare(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at) SELECT ?1,?2,?3,?4,?5,?6,?7
        WHERE EXISTS(SELECT 1 FROM contacts WHERE id=?2) ON CONFLICT DO NOTHING`)
        .bind(row.id, person.id, row.email, status, row.channel_status_at, row.created_at, row.updated_at));
  }
  await writeAll(db, statements);
}

/** Everyone who stopped or was blocked by the later backup is stopped here too. Nobody becomes reachable again. */
async function carryStops(db, salt, rows) {
  await keepSaidElsewhere(db, salt, rows);
  const { results } = await db.prepare('SELECT id FROM contacts').all();
  const present = new Set(results.map(row => row.id));
  const insert = async (table, values, conflict = '') => {
    const columns = (await db.prepare(`PRAGMA table_info(${quote(table)})`).all()).results.map(column => column.name);
    return values.map(row => {
      const names = columns.filter(name => Object.hasOwn(row, name));
      return db.prepare(`INSERT ${conflict ? '' : 'OR IGNORE '}INTO ${quote(table)} (${names.map(quote).join(',')}) VALUES (${names.map(() => '?').join(',')}) ${conflict}`)
        .bind(...names.map(name => row[name]));
    });
  };
  const known = row => present.has(row.contact_id);
  const statements = [
    ...await insert('audience_portable_hashes', rows.audience_portable_hashes),
    ...await insert('surviving_opt_outs', rows.surviving_opt_outs),
    ...await insert('reader_stops', rows.reader_stops),
    ...await insert('contact_suppressions', rows.contact_suppressions.map(row => known(row) ? row : { ...row, contact_id: null })),
    ...await insert('contact_history', rows.contact_history.filter(known)),
    // An agent the owner stopped since stays stopped. Its key is in no backup.
    ...await insert('agent_door_agents', rows.agent_door_agents.filter(row => row.revoked), 'ON CONFLICT(id) DO UPDATE SET revoked=1'),
    ...await insert('subscriber_topic_opt_outs', rows.subscriber_topic_opt_outs.filter(known)),
    ...await insert('subscriber_preferences', rows.subscriber_preferences.filter(known),
      `ON CONFLICT(contact_id) DO UPDATE SET email_interval_days=excluded.email_interval_days,paused_until=excluded.paused_until,
        revision=excluded.revision,updated_at=excluded.updated_at WHERE excluded.updated_at>subscriber_preferences.updated_at`),
  ];
  // Somebody who stopped before the older backup, agreed again and stopped once more has one record with a later time.
  // With the earlier one their stop would read as older than their yes.
  for (const row of rows.surviving_opt_outs) statements.push(db.prepare(`UPDATE surviving_opt_outs SET occurred_at=?1,updated_at=max(updated_at,?2)
    WHERE destination_hash=?3 AND channel=?4 AND reason=?5 AND occurred_at<?1`).bind(row.occurred_at, row.updated_at, row.destination_hash, row.channel, row.reason));
  for (const row of rows.reader_stops) statements.push(db.prepare(`UPDATE reader_stops SET asked_at=?1,recorded_at=?2,asked_how=?3,recorded_by=?4
    WHERE destination_hash=?5 AND asked_at<?1`).bind(row.asked_at, row.recorded_at, row.asked_how, row.recorded_by, row.destination_hash));
  // A key revoked since stays revoked, or the application that held it could read and change contacts here.
  for (const row of rows.integration_credentials) if (row.revoked_at !== null) statements.push(
    db.prepare('UPDATE integration_credentials SET revoked_at=?1 WHERE id=?2 AND revoked_at IS NULL').bind(row.revoked_at, row.id));
  // The contact page dates a status by the row's last change.
  const changed = 'updated_at=max(updated_at,coalesce(?2,updated_at))';
  const profile = (channel, where) => `UPDATE contacts SET ${channel}_status=?1,${channel}_status_at=?2,${changed} WHERE ${where} AND ${channel}_status NOT IN ('suppressed',?1)`;
  const channels = [['email', 'contact_email_addresses', 'email'], ['sms', 'contact_phones', 'phone_e164']];
  for (const [channel, table, address] of channels) {
    for (const row of rows[table]) if (stopped.includes(row.channel_status)) statements.push(
      db.prepare(profile(channel, `id=(SELECT contact_id FROM ${table} WHERE ${address}=?3)`)).bind(row.channel_status, row.channel_status_at, row[address]),
      db.prepare(`UPDATE ${table} SET channel_status=?1,channel_status_at=?2,${changed} WHERE ${address}=?3 AND channel_status NOT IN ('suppressed',?1)`)
        .bind(row.channel_status, row.channel_status_at, row[address]));
    for (const row of rows.contacts) if (stopped.includes(row[`${channel}_status`])) statements.push(
      db.prepare(profile(channel, 'id=?3')).bind(row[`${channel}_status`], row[`${channel}_status_at`], row.id));
  }
  await writeAll(db, statements);
}

/** Repeats the later deletions with Mango's own contact deletion. Returns the contacts it could not delete. */
async function repeatDeletions(db, bucket, salt, deleted, report) {
  if (!deleted.length) return [];
  const { module } = await runnerImport(join(root, 'src/core/features/audience/erasure/service.ts'),
    { root, configFile: false, logLevel: 'error', resolve: { alias: { '@': join(root, 'src') } } });
  const service = module.createContactErasure(db, salt, { ASSETS_BUCKET: bucket });
  // The operator who holds this local copy's files and keys asked for the restore.
  const context = { destination: 'mango', authorization: { principalId: 'restore', predicate: () => ({ sql: '1=1', params: [] }) } };
  const failed = [];
  for (const [index, id] of deleted.entries()) {
    report(`Deleting again: contact ${index + 1} of ${deleted.length}`);
    let receipt;
    try { receipt = await service.begin(id, context); }
    catch (error) { if (!(error instanceof module.ErasureAmbiguousText)) throw error; failed.push(id); continue; }
    while (receipt?.state === 'pending') receipt = await service.advance(receipt.reference, context);
  }
  return failed;
}

export async function applyLaterDecisions(db, bucket, salt, later, report) {
  let failed;
  try {
    await carryStops(db, salt, later.rows);
    failed = await repeatDeletions(db, bucket, salt, later.deleted, report);
    // From here on this copy refuses every backup older than the later one, as the source did.
    const { epoch } = await db.prepare('SELECT epoch FROM rer_portability_state WHERE id=1').first();
    await db.batch(mergeJournal(db, later.manifest, { epoch: Math.max(epoch, later.manifest.epoch) }));
  } catch (error) {
    report(`Later decisions stopped: ${error.message}`);
    throw new RerError('restore_incomplete', 'The backup is in, but the later deletions and stops are not all applied. Do not use this copy. Start again in a new empty copy with the same two backups.', 1, { cause: error });
  }
  if (failed.length) throw new RerError('restore_incomplete', `The backup and the later stops are in, but ${failed.length} people deleted since are back, because another record holds their name or a note too short to remove safely. Open each contact in this copy, edit that record and delete the contact before you use the copy: ${failed.join(', ')}.`, 1);
}
