import type { ImportPlan } from '@/vendor/base/import-kit/src/types';
import type { Platform } from '@/core/shared/platform';
import { sha256 } from '@/core/shared/ids';
import { sourcePresets } from '../move-in/csv-sources';
import { listOf } from '../move-in/list-name';
import { readAudienceSnapshots } from './import-read';
import type { ImportState } from './import-state';
import type { NormalizedImportRow } from './import-normalize';
import type { NativeRow } from './import-types';
import { recipientOptOuts, recipientSuppression } from './public-resubscribe-policy';

// People Mango keeps off whom a file made after they left still calls subscribed. A sign-up on the old
// tool's form changes nothing here, so the owner has to hear of it. Everything is read from what an import
// records of each person already (audience_import_observations) and from the stops themselves.

export type ListedGroup = 'signed_up_again' | 'still_listed' | 'leave_alone';
export type Listed = {
  group: ListedGroup;
  /** When they left. An imported stop holds the time of its import, so then it is the latest it can be. */ left: number;
  /** The file that says subscribed, and when Mango read it. */ file: string; at: number;
  /** An earlier file of the same list held them as unsubscribed. */ before?: { file: string; at: number };
  /** The sign-up time in the file, where it is later than their leaving. */ signedUp?: number;
};
type Said = { word: string; tool: string; file: string; at: number; times: unknown[] };
type Person = { status: string; statusAt: number; optOuts: NativeRow[]; suppressions: NativeRow[]; never: boolean };

const subscribedWords = new Set(['confirmed', 'active', 'subscribed', '1']), leftWords = new Set(['unsubscribed', 'cancelled', 'canceled', 'inactive', '2']);
const words = (status: string) => status.toLowerCase().split(';').map(word => word.trim()).filter(Boolean);
const called = (status: string) => { const all = words(status); return all.length > 0 && all.every(word => subscribedWords.has(word)); };
const calledLeft = (status: string) => words(status).some(word => leftWords.has(word));
/** What a file said of a person it keeps from mail although its own status word does not show it. */
export const wordOf = (source: string, status: string) =>
  ['unsubscribed', 'suppressed'].includes(status) && (called(source) || source === 'source-status-missing') ? `${source}; ${status}` : source;

const method = 'csv-import';
/** Mango's own export says what Mango held, not what another tool holds. */
const ownExport = `${method}:Mango`;
/** Names the tool beside the method, so that a later file is compared only with files of the same tool. */
export const importMethod = (preset: string) => preset === 'mango' ? ownExport : Object.hasOwn(sourcePresets, preset) ? `${method}:${sourcePresets[preset]}` : method;
/** One list exported as a file for each status, and the code Mailchimp puts in every name. */
const listName = (file: string) => listOf(file).replace(/(?:un|non[-_ ]?)?subscribed|cleaned/g, '').replace(/_[0-9a-f]{6,}(?=\.csv$)/, '');
const sameList = (a: Said, b: Said) => a.tool !== method && b.tool !== method ? a.tool === b.tool : listName(a.file) === listName(b.file);

const time = (value: unknown) => {
  const text = String(value ?? '').trim(), at = Date.parse(/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d(\.\d+)?)?$/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  return Number.isFinite(at) ? at : 0;
};
const observations = (rows: NativeRow[]): Said[] => rows.filter(row => row.capture_method !== ownExport).sort((a, b) => Number(b.created_at) - Number(a.created_at) || String(b.id).localeCompare(String(a.id)))
  .map(row => ({ word: String(row.source_status), tool: String(row.capture_method), file: String(row.source_file), at: Number(row.created_at), times: [row.optin_time, row.confirm_time] }));

const isStopped = (status: string) => status === 'unsubscribed' || status === 'suppressed';
const leftAt = ({ statusAt, optOuts, suppressions }: Person) => optOuts.length + suppressions.length ? Math.max(...[...optOuts, ...suppressions].map(row => Number(row.occurred_at))) : statusAt;
/** Only a plain unsubscribe leaves room for a question. A complaint, "never write again", an erasure, a block and failed mail do not. */
const mayAsk = ({ status, optOuts, suppressions, never }: Person) => !never && (status !== 'suppressed' || suppressions.length > 0)
  && !optOuts.some(row => row.reason === 'erasure-opt-out')
  && recipientOptOuts(optOuts.map(row => ({ id: String(row.id), reason: String(row.reason), createdAt: new Date(Number(row.created_at)) })))
  && suppressions.every(row => recipientSuppression({ cause: String(row.cause), providerEventId: row.provider_event_id as string | null }));

/** What the newest file says about somebody who left, beside everything earlier files said. Being
 * subscribed there is no sign-up by itself: people who left only in Mango were never taken off there. */
function listed(person: Person, [now, ...earlier]: Said[]): Listed | undefined {
  if (!isStopped(person.status) || !now || !called(now.word)) return undefined;
  const left = leftAt(person), found = { left, file: now.file, at: now.at };
  if (now.at < left) return undefined;
  if (!mayAsk(person)) return { group: 'leave_alone', ...found };
  const signedUp = Math.max(...now.times.map(time)), before = earlier.find(said => calledLeft(said.word) && sameList(said, now));
  const more = { ...(signedUp > left && signedUp <= now.at ? { signedUp } : {}), ...(before ? { before: { file: before.file, at: before.at } } : {}) };
  // A stop recorded after that earlier file may also be later than the new sign-up, so then nothing is certain.
  return { group: more.signedUp || before && before.at >= left ? 'signed_up_again' : 'still_listed', ...found, ...more };
}

/** Who among these addresses asked never to be written to again. */
async function neverAgain(db: { prepare: D1Database['prepare'] }, hashes: string[]) {
  return new Set((await db.prepare('SELECT destination_hash hash FROM reader_stops WHERE destination_hash IN (SELECT value FROM json_each(?))').bind(JSON.stringify(hashes)).all<{ hash: string }>()).results.map(row => row.hash));
}

/** Reads each row of a file against the people Mango keeps off. listed: what the owner should hear of. news:
 * the file says something about them that no import has recorded. outdated: the file is older than their leaving. */
export async function readListed(db: D1Database, state: ImportState, rows: NormalizedImportRow[], salt: string, now: number, tools: Map<string, string>, exportedAt: (file: string) => number | undefined) {
  const found = new Map<NormalizedImportRow, { listed?: Listed; news: boolean; outdated: boolean }>();
  const byHash = (items: NativeRow[]) => {
    const all = new Map<string, NativeRow[]>();
    for (const item of items) if (item.channel === 'email') all.set(String(item.destination_hash), [...all.get(String(item.destination_hash)) ?? [], item]);
    return (hash: string) => all.get(hash) ?? [];
  };
  const optOutsOf = byHash(state.optOuts), suppressionsOf = byHash(state.suppressions);
  const stopped = (await Promise.all(rows.filter(row => row.email && !row.ledger && tools.get(row.file) !== ownExport).map(async row => {
    const id = state.byIdentity.get(row.email), tables = id ? state.snapshots.get(id)?.tables : undefined, contact = tables?.contacts[0], hash = await sha256(`${salt}:${row.email}`);
    const optOuts = optOutsOf(hash), suppressions = suppressionsOf(hash);
    // Mango can hold a stop without a contact: the import then adds the person as stopped.
    const status = contact ? String(contact.email_status) : suppressions.length ? 'suppressed' : optOuts.length ? 'unsubscribed' : '';
    return { row, hash, said: observations(tables?.audience_import_observations ?? []), person: { status, statusAt: Number(contact?.email_status_at ?? 0), optOuts, suppressions, never: false } };
  }))).filter(item => isStopped(item.person.status));
  if (!stopped.length) return found;
  const never = await neverAgain(db, stopped.map(item => item.hash));
  for (const { row, hash, said, person } of stopped) {
    person.never = never.has(hash);
    const word = row.values.source_status ?? '', made = exportedAt(row.file);
    // The owner types the export time to the minute.
    const outdated = called(word) && made !== undefined && made + 60_000 <= leftAt(person);
    const after = outdated ? undefined : listed(person, [{ word, tool: tools.get(row.file) ?? method, file: row.file, at: now, times: [row.values.occurred_at, row.values.confirmed_at] }, ...said]);
    const news = !outdated && (after?.group !== listed(person, said)?.group || calledLeft(word) && Boolean(said[0]) && !calledLeft(said[0].word));
    found.set(row, { ...(after ? { listed: after } : {}), news, outdated });
  }
  return found;
}

/** Keeps what the file said about a person another import still holds. That contact takes no change from this
 * import, and without this record nobody could tell later that they had left there, or came back. */
export async function recordNoted(db: D1Database, plan: ImportPlan, now = Date.now()) {
  const statements = plan.entries.flatMap(entry => {
    const row = entry.source.payload as unknown as NormalizedImportRow;
    return row.noted && !entry.rejection ? [db.prepare(`INSERT INTO audience_import_observations(id,contact_id,source_file,source_row,source_status,capture_method,capture_source,optin_time,confirm_time,created_at,updated_at)
      SELECT ?1,id,?3,?4,?5,?6,?7,?8,?9,?10,?10 FROM contacts WHERE id=?2 ON CONFLICT(id) DO NOTHING`)
      .bind(`${plan.fingerprint.slice(0, 16)}:${row.row}:${row.noted.contactId}`, row.noted.contactId, row.file, row.row, row.values.source_status, row.noted.method, `CSV import: ${row.file}`, row.values.occurred_at || null, row.values.confirmed_at || null, now)] : [];
  });
  for (let start = 0; start < statements.length; start += 100) await db.batch(statements.slice(start, start + 100));
}

export const listedCounts = (rows: NormalizedImportRow[]) => {
  const count = (group: ListedGroup) => rows.filter(row => row.listed?.group === group).length;
  return { signed_up_again: count('signed_up_again'), still_listed: count('still_listed'), leave_alone: count('leave_alone') };
};

const most = 1000;
/** Everybody the newest file about them calls subscribed although they left. Whoever confirms in Mango, or is
 * unsubscribed in the next file, is no longer here. For signed-in staff who may import: it names people. */
export async function peopleListed(platform: Platform) {
  const db = platform.database.$client, salt = platform.config.contactHashSalt;
  const candidates = (await db.prepare(`SELECT id,word FROM (SELECT c.id,c.email_status_at stopped,o.created_at at,o.source_status word,row_number() OVER (PARTITION BY o.contact_id ORDER BY o.created_at DESC,o.id DESC) newest
      FROM contacts c JOIN audience_import_observations o ON o.contact_id=c.id WHERE o.capture_method<>?1 AND c.email IS NOT NULL AND c.email_status IN ('unsubscribed','suppressed'))
    WHERE newest=1 AND at>=stopped ORDER BY at DESC,id`).bind(ownExport).all<{ id: string; word: string }>()).results.filter(row => called(row.word));
  const snapshots = await readAudienceSnapshots(db as unknown as Parameters<typeof readAudienceSnapshots>[0], salt, candidates.slice(0, most).map(row => row.id));
  const hashes = new Map(await Promise.all([...snapshots].map(async ([id, { tables }]) => [id, await sha256(`${salt}:${tables.contacts[0].email}`)] as const)));
  const never = await neverAgain(db, [...hashes.values()]);
  const people = candidates.slice(0, most).flatMap(({ id }) => {
    const tables = snapshots.get(id)?.tables, contact = tables?.contacts[0], hash = hashes.get(id)!;
    if (!tables || !contact) return [];
    const mine = (item: NativeRow) => item.destination_hash === hash && item.channel === 'email';
    const found = listed({ status: String(contact.email_status), statusAt: Number(contact.email_status_at), optOuts: tables.surviving_opt_outs.filter(mine), suppressions: tables.contact_suppressions.filter(mine), never: never.has(hash) }, observations(tables.audience_import_observations));
    return found ? [{ id, email: String(contact.email), ...found }] : [];
  });
  return { people, more: candidates.length > most };
}
