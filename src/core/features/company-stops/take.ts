import { sha256, ulid } from '@/core/shared/ids';
import { domainSpellings } from '../audience/import-address';
import { claimPortableRestrictions, portableHash } from '../audience/portable-hashes';
import { ownStopSql } from '../audience/public-resubscribe-policy';
import { rejoinedSql, stopSpellings } from '../audience/reader-standing';
import type { Stop } from './company-stops';
import { saidElsewhereId } from './said';

type Commit = (statements: D1PreparedStatement[]) => Promise<unknown>;
/** One address a stop holds for. `contact` is whose it is, or null when Mango holds it for nobody. */
type Covered = { i: number; email: string; hash: string; at: number; contact: string | null };
type Known = { i: number; yes_at: number | null; stands: number; erased: number };

/** The last subscription confirmed after a stop. An imported time is no such yes. */
const laterYes = (channel: 'email' | 'sms', destination: string, at: string) => `(SELECT max(e.confirmed_at) FROM consent_evidence e
  JOIN consent_confirmations p ON p.consent_evidence_id=e.id AND p.confirmed_at IS NOT NULL
  WHERE e.channel='${channel}' AND e.destination=${destination} AND e.confirmed_at>${at})`;

/** A stop stands when it holds, with its time or a later one, for every address it covers. */
const known = `SELECT i,max(yes_at) yes_at,min(stands) stands,max(erased) erased FROM (SELECT s.value->>'i' i,
    ${laterYes('email', "s.value->>'email'", "s.value->>'at'")} yes_at,
    EXISTS(SELECT 1 FROM surviving_opt_outs o WHERE o.destination_hash=s.value->>'hash' AND o.channel='email' AND ${ownStopSql('o')}
      AND o.occurred_at>=s.value->>'at' AND NOT ${rejoinedSql("s.value->>'email'", 'o.occurred_at')}) stands,
    EXISTS(SELECT 1 FROM surviving_opt_outs o WHERE o.destination_hash=s.value->>'hash' AND o.channel='email' AND o.reason='erasure-opt-out') erased
  FROM json_each(?1) s) GROUP BY i ORDER BY i`;
/** The people behind these addresses, with every address each of them has: a reader who moved left the old one behind. */
const people = `SELECT b.email,b.contact_id contact FROM contact_email_addresses b
  WHERE b.contact_id IN (SELECT a.contact_id FROM contact_email_addresses a WHERE a.email IN (SELECT value FROM json_each(?1)))`;
const phones = `SELECT c.value->>'at' at,p.phone_e164 phone,p.contact_id contact FROM json_each(?1) c JOIN contact_phones p ON p.contact_id=c.value->>'contact'
  WHERE ${laterYes('sms', 'p.phone_e164', "c.value->>'at'")} IS NULL`;

// ?1 is the list of stops to record, ?2 the moment Mango learned of them.
const rows = 'FROM json_each(?1) r';
const status = (table: string, column: string, address: string, channel: 'email' | 'sms') => `UPDATE ${table} SET ${column}='unsubscribed',${column}_at=max(COALESCE(${column}_at,0),s.at),updated_at=?2
  FROM (SELECT r.value->>'address' address,max(r.value->>'at') at ${rows} WHERE r.value->>'channel'='${channel}' GROUP BY 1) s WHERE ${address}=s.address AND ${column}<>'suppressed'`;
const person = (column: string, channel: 'email' | 'sms') => `UPDATE contacts SET ${column}='unsubscribed',${column}_at=max(COALESCE(${column}_at,0),s.at),updated_at=?2
  FROM (SELECT r.value->>'contact' contact,max(r.value->>'at') at ${rows} WHERE r.value->>'channel'='${channel}' GROUP BY 1) s WHERE id=s.contact AND ${column}<>'suppressed'`;
const newPeople = `INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,sms_status_at,created_at,updated_at)
  SELECT r.value->>'contact',r.value->>'address',r.value->>'address',CASE WHEN EXISTS(SELECT 1 FROM contact_suppressions c
    WHERE c.channel='email' AND c.destination_hash=r.value->>'hash') THEN 'suppressed' ELSE 'unsubscribed' END,'non-subscribed',r.value->>'at',?2,?2,?2
  ${rows} WHERE r.value->>'fresh'=1 ON CONFLICT DO NOTHING`;
const newAddresses = `INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at)
  SELECT c.id||'_email',c.id,c.email,c.email_status,c.email_status_at,?2,?2 ${rows} JOIN contacts c ON c.id=r.value->>'contact' WHERE r.value->>'fresh'=1 ON CONFLICT DO NOTHING`;
const optOuts = `INSERT INTO surviving_opt_outs(id,destination_hash,channel,reason,occurred_at,created_at,updated_at)
  SELECT r.value->>'id',r.value->>'hash',r.value->>'channel','company-stop',r.value->>'at',?2,?2 ${rows} WHERE 1
  ON CONFLICT(destination_hash,channel,reason) DO UPDATE SET occurred_at=excluded.occurred_at,updated_at=excluded.updated_at WHERE excluded.occurred_at>surviving_opt_outs.occurred_at`;
const portable = `INSERT INTO audience_portable_hashes(destination_hash,portable_hash) SELECT r.value->>'hash',r.value->>'portable' ${rows} WHERE 1 ON CONFLICT DO NOTHING`;
const words = `INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
  SELECT r.value->>'said',c.id,'opt-out',r.value->>'said_to',r.value->>'at',?2,?2 ${rows} JOIN contacts c ON c.id=r.value->>'contact' WHERE r.value->>'channel'='email' ON CONFLICT DO NOTHING`;

/** Every way Mango can hold the address: both spellings of an accented domain, in brackets, and an accent kept as two characters. */
const heldAs = (email: string) => [...new Set(stopSpellings(email).flatMap(value => [value, value.normalize('NFD')]))];

/** What each stop covers: every address of the person who has it, and both spellings of an accented domain. */
async function coveredBy(db: D1Database, salt: string, stops: readonly Stop[]) {
  const { results } = await db.prepare(people).bind(JSON.stringify(stops.flatMap(stop => heldAs(stop.email)))).all<{ email: string; contact: string }>();
  const owner = new Map(results.map(row => [row.email, row.contact])), theirs = new Map<string, string[]>();
  for (const { email, contact } of results) theirs.set(contact, [...theirs.get(contact) ?? [], email]);
  return (await Promise.all(stops.map(async ({ email, at }, i) => {
    const contacts = new Set(heldAs(email).flatMap(value => owner.get(value) ?? []));
    const emails = new Set([email, ...[...contacts].flatMap(contact => theirs.get(contact)!)].flatMap(value => [value, ...domainSpellings(value)]));
    return Promise.all([...emails].map(async (value): Promise<Covered> => ({ i, email: value, hash: await sha256(`${salt}:${value}`), at: Date.parse(at), contact: owner.get(value) ?? null })));
  }))).flat();
}

/** Records what people said to another tool. A stop that already stands, a person who confirmed a subscription here
 * after it, and an erased person stay as they are. Everybody else gets no marketing from Mango any more, by email or text.
 * Whoever said it again later may have said yes to another tool in between, so the later time is kept and handed on. */
export async function takeStops(db: D1Database, salt: string, now: number, stops: readonly Stop[], commit: Commit) {
  const covered = await coveredBy(db, salt, stops);
  await claimPortableRestrictions(db, salt, covered.map(row => row.email));
  const { results } = await db.prepare(known).bind(JSON.stringify(covered)).all<Known>();
  const held = new Set(covered.flatMap(row => row.contact ? [row.i] : []));
  const standing = (row: Known) => Boolean(row.stands || row.erased && !held.has(row.i));
  const newer = results.filter(row => !standing(row) && row.yes_at !== null), taking = new Set(results.filter(row => !standing(row) && row.yes_at === null).map(row => row.i));
  const answer = { taken: taking.size, already: results.length - taking.size - newer.length,
    newer_yes: newer.map(row => ({ email: stops[row.i].email, yes_at: new Date(row.yes_at!).toISOString() })) };
  if (!taking.size) return answer;
  // Somebody Mango never saw is kept with their address, so the company's other tools can be told. A second spelling is kept as a hash.
  const recorded = covered.filter(row => taking.has(row.i)).map(row => {
    const fresh = !held.has(row.i) && row.email === stops[row.i].email;
    return { ...row, fresh: fresh ? 1 : 0, contact: row.contact ?? (fresh ? ulid(now) : null) };
  });
  const theirs = [...new Map(recorded.flatMap(({ contact, at }) => contact ? [[`${contact}:${at}`, { contact, at }] as const] : [])).values()];
  const texts = (await db.prepare(phones).bind(JSON.stringify(theirs)).all<{ phone: string; at: number; contact: string }>()).results;
  const list = JSON.stringify([
    ...recorded.map(({ email, ...row }) => ({ ...row, channel: 'email', address: email, id: ulid(now), portable: portableHash(email),
      ...(row.contact ? { said: saidElsewhereId(row.hash, row.at), said_to: stops[row.i].said_to } : {}) })),
    ...await Promise.all(texts.map(async ({ phone, at, contact }) => ({ channel: 'sms', address: phone, at, contact, id: ulid(now),
      hash: await sha256(`${salt}:${phone}`), portable: portableHash(phone) }))),
  ]);
  await commit([newPeople, newAddresses, optOuts, portable, status('contact_email_addresses', 'channel_status', 'email', 'email'),
    status('contact_phones', 'channel_status', 'phone_e164', 'sms'), person('email_status', 'email'), person('sms_status', 'sms'), words]
    .map(sql => /\?2/.test(sql) ? db.prepare(sql).bind(list, now) : db.prepare(sql).bind(list)));
  return answer;
}
