import type { Database } from '@/core/platform/db/client';
import { keptAction } from '../import-keep';
import { createSegmentFacts } from '../segment-facts';
import { tagCounts } from './review';

const written = `SELECT p.target_id FROM ik_d1_streams s JOIN ik_d1_stream_pages g ON g.stream_id=s.id JOIN ik_provenance p ON p.job_id=g.job_id
  WHERE s.destination='mango' AND s.principal_id=? AND s.operation_key=? AND p.reversed=0 AND p.target_kind='contact'`;

/** What Mango holds now of the people this import wrote, read from the contacts themselves. */
export async function importedNow(database: Database, principalId: string, planId: string) {
  const people = (await database.$client.prepare(`SELECT id,email_status AS status FROM contacts WHERE id IN (${written})`).bind(principalId, planId).all<{ id: string; status: string }>()).results;
  const profiles = await createSegmentFacts(database.$client).segmentProfilesFor(people.map(person => person.id));
  const held = (...statuses: string[]) => people.filter(person => statuses.includes(person.status)).length;
  return { people: people.length, subscribed: held('subscribed'), not_subscribed: held('non-subscribed', 'pending'), unsubscribed: held('unsubscribed'), suppressed: held('suppressed'),
    tags: tagCounts([...profiles.values()].map(profile => profile.tags)) };
}

/** What an undo left: people a person changed after the import wrote them. */
export async function keptByUndo(db: D1Database, principalId: string, planId: string) {
  const row = await db.prepare("SELECT count(*) AS people FROM lifecycle_audit_entries WHERE entity_type='audience-import' AND action=? AND entity_id=(SELECT id FROM ik_d1_streams WHERE destination='mango' AND principal_id=? AND operation_key=?)")
    .bind(keptAction, principalId, planId).first<{ people: number }>();
  return { changed_by_a_person: row?.people ?? 0 };
}
