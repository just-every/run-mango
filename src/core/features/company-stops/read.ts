import { sha256 } from '@/core/shared/ids';
import { ownStopSql } from '../audience/public-resubscribe-policy';
import { stopSpellings } from '../audience/reader-standing';
import { createCompanyMailStore } from '../company-mail/store';
import { stopAddress, STOPS_AT_ONCE, type Stop } from './company-stops';
import { saidElsewhereJoin, saidToSql } from './said';

type Listed = { email: string; at: number; said_to: string; learned: number; id: string };

/** One row for each person, their latest stop, in the order Mango learned of it. Whoever signed up here again is still
 * in it: that yes was given to Mango, and the other tools have to hear of the stop. A stop that an earlier tool's list
 * repeats is in it with the later time, because the person may have said yes elsewhere in between. */
const listed = `SELECT * FROM (SELECT a.email,o.id,o.occurred_at at,o.updated_at learned,${saidToSql} said_to,
    row_number() OVER (PARTITION BY o.destination_hash ORDER BY o.occurred_at DESC,o.reason='provider-unsubscribe',o.id) latest
  FROM company_mail_addresses m JOIN contact_email_addresses a ON a.id=m.address_id
  JOIN surviving_opt_outs o ON o.destination_hash=m.destination_hash ${saidElsewhereJoin} WHERE o.channel='email' AND ${ownStopSql('o')}) WHERE latest=1`;
/** Stops kept only as a hash: the address is gone, or was never a contact here. ?1 lists the other spellings of known addresses. */
const unknown = `SELECT count(*) n FROM (SELECT o.destination_hash hash FROM surviving_opt_outs o WHERE o.channel='email' AND ${ownStopSql('o')}
    UNION SELECT destination_hash FROM reader_stops)
  WHERE hash NOT IN (SELECT m.destination_hash FROM company_mail_addresses m JOIN contact_email_addresses a ON a.id=m.address_id WHERE m.destination_hash IS NOT NULL)
    AND hash NOT IN (SELECT value FROM json_each(?1))`;

/** A stop at an accented domain is kept under both of its spellings. The second one is no stop of somebody unknown. */
async function otherSpellings(db: D1Database, salt: string) {
  const { results } = await db.prepare(`SELECT a.email FROM company_mail_addresses m JOIN contact_email_addresses a ON a.id=m.address_id
    WHERE m.destination_hash IS NOT NULL AND (a.email GLOB '*[^ -~]*' OR a.email GLOB '*[@.]xn--*')`).all<{ email: string }>();
  return JSON.stringify(await Promise.all(results.flatMap(row => stopSpellings(row.email)).map(email => sha256(`${salt}:${email}`))));
}

/** Stops are kept under the hash of an address, so a stopped address needs its hash before its stop can be read. */
async function nameHashes(db: D1Database, salt: string) {
  const store = createCompanyMailStore({ $client: db }), batch = 5000;
  for (;;) {
    const rows = await store.stoppedWithoutHash(batch, true);
    if (rows.length) await store.saveHashes(await Promise.all(rows.map(async row => ({ id: row.id, hash: await sha256(`${salt}:${row.email}`) }))));
    if (rows.length < batch) return;
  }
}

/** The mark names the last stop that was read and how many came before it. When that count no longer fits, one was
 * lifted or arrived with an older time, and reading starts again: a repeat is safe, a gap is not. */
async function start(db: D1Database, mark: string) {
  const [, learned, id, count] = /^(\d{1,15})_(.{1,150})_(\d{1,9})$/.exec(mark) ?? [];
  if (id !== undefined) {
    const before = await db.prepare(`SELECT count(*) n FROM (${listed}) WHERE (learned,id)<=(?,?)`).bind(Number(learned), id).first<{ n: number }>();
    if (before!.n === Number(count)) return { learned: Number(learned), id, count: before!.n, mark };
  }
  return { learned: -1, id: '', count: 0, mark: '' };
}

/** Who said stop, as Mango knows it, since a mark. `without` leaves out the ones the caller just gave. */
export async function heardStops(db: D1Database, salt: string, mark: string, without: ReadonlySet<string> = new Set()) {
  await nameHashes(db, salt);
  const from = await start(db, mark);
  const [page, lost] = await db.batch([
    db.prepare(`SELECT email,at,said_to,learned,id FROM (${listed}) WHERE (learned,id)>(?,?) ORDER BY learned,id LIMIT ?`).bind(from.learned, from.id, STOPS_AT_ONCE + 1),
    db.prepare(unknown).bind(await otherSpellings(db, salt)),
  ]) as [D1Result<Listed>, D1Result<{ n: number }>];
  const rows = page.results.slice(0, STOPS_AT_ONCE), last = rows.at(-1);
  const stops: Stop[] = rows.map(row => ({ email: stopAddress(row.email) ?? row.email, at: new Date(row.at).toISOString(), said_to: row.said_to }));
  return { stops: stops.filter(stop => !without.has(stop.email)), mark: last ? `${last.learned}_${last.id}_${from.count + rows.length}` : from.mark,
    more: page.results.length > rows.length, address_unknown: lost.results[0].n };
}
