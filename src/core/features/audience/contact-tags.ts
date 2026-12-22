import type { Database } from '@/core/platform/db/client';
import { canonicalEmail } from './identity';
import { createSegmentFacts } from './segment-facts';

export type TagChange = { tag: string; present: boolean };
export type UnusableRows = { reason: string; rows: number[] };

/** The people behind a list of addresses. Rows count from 1, and an unusable one is named by its number only. */
export async function contactsByEmail(db: D1Database, emails: string[]) {
  const wanted = new Set<string>(), unusable = new Map<string, number[]>();
  emails.forEach((value, index) => {
    const reject = (reason: string) => { unusable.set(reason, [...unusable.get(reason) ?? [], index + 1]); };
    let email: string | undefined;
    try { email = canonicalEmail(value.trim()); } catch { return reject('Email address is not valid'); }
    if (!email) return reject('No email address');
    if (wanted.has(email)) return reject('Repeats an earlier row');
    wanted.add(email);
  });
  const found = (await db.prepare(`SELECT COALESCE(a.contact_id,c.id) id FROM json_each(?) j
    LEFT JOIN contact_email_addresses a ON a.email=j.value LEFT JOIN contacts c ON c.email=j.value
    WHERE COALESCE(a.contact_id,c.id) IS NOT NULL`).bind(JSON.stringify([...wanted])).all<{ id: string }>()).results;
  return {
    ids: [...new Set(found.map(row => row.id))],
    notInMango: wanted.size - found.length,
    unusable: [...unusable].map(([reason, rows]): UnusableRows => ({ reason, rows })),
  };
}

/** What a tag change would do to these people now, and the one statement that does it. A tag set here
 * sits over imported and synced tags, so repeating an old import neither brings it back nor drops it. */
export async function changeTags(database: Database, ids: string[], changes: TagChange[]) {
  const db = database.$client;
  const [contacts, profiles] = await Promise.all([
    db.prepare('SELECT id,merge_lock FROM contacts WHERE id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(ids)).all<{ id: string; merge_lock: string | null }>().then(rows => rows.results),
    createSegmentFacts(db).segmentProfilesFor(ids),
  ]);
  const people = contacts.filter(contact => !contact.merge_lock).map(contact => contact.id);
  return {
    people: people.length,
    beingMerged: contacts.length - people.length,
    tags: changes.map(({ tag, present }) => {
      const changed = people.filter(id => profiles.get(id)!.tags.includes(tag) !== present).length;
      return { tag, change: present ? 'added' as const : 'taken_off' as const, changed, already_so: people.length - changed };
    }),
    statement: db.prepare(`INSERT INTO contact_tag_overrides(contact_id,tag,present)
      SELECT c.id,json_extract(t.value,'$.tag'),json_extract(t.value,'$.present')
      FROM json_each(?) p JOIN contacts c ON c.id=p.value AND c.merge_lock IS NULL JOIN json_each(?) t WHERE true
      ON CONFLICT(contact_id,tag) DO UPDATE SET present=excluded.present WHERE contact_tag_overrides.present<>excluded.present`)
      .bind(JSON.stringify(people), JSON.stringify(changes)),
  };
}
