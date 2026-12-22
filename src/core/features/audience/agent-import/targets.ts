import type { D1ImportContext, D1TargetAdapter } from '@/vendor/base/import-kit/src/d1/index';
import type { TargetRow } from '@/vendor/base/import-kit/src/types';
import { readAudienceSnapshots, snapshotTargets } from '../import-read';

const together = 200;

/** The import kit reads each contact on its own, a dozen queries apiece. An import knows beforehand
 * which contacts it will meet, so they are read together. Every write is still fenced on the exact
 * contact it was decided from: one that changed after this read stops the page, and nothing is lost. */
export function readTogether(targets: D1TargetAdapter, salt: string, ids: string[]): D1TargetAdapter {
  const position = new Map(ids.map((id, index) => [id, index])), read = new Map<string, TargetRow | undefined>();
  return {
    ...targets,
    async read(db, destination, _kind, id) {
      const at = position.get(id);
      if (at === undefined) return undefined;
      if (!read.has(id)) {
        const next = ids.slice(at, at + together);
        const found = await snapshotTargets(db, destination, await readAudienceSnapshots(db, salt, next), true);
        for (const item of next) read.set(item, found.get(item));
      }
      const row = read.get(id);
      // A second look at the same contact in one request sees what this request wrote.
      read.delete(id);
      return row;
    },
  };
}

type Database = D1ImportContext['storage']['database'];
/** The plan's contacts that Mango already holds and this import has not written yet, in its own order. */
export async function contactsToMeet(db: Database, planId: string, streamId: string) {
  return (await db.prepare(`SELECT c.contact_id AS id FROM audience_import_plan_contacts c JOIN contacts k ON k.id=c.contact_id WHERE c.fingerprint=? AND c.contact_id<>''
    AND NOT EXISTS(SELECT 1 FROM ik_provenance p JOIN ik_d1_stream_pages s ON s.job_id=p.job_id AND s.stream_id=? WHERE p.reversed=0 AND p.destination='mango' AND p.target_kind='contact' AND p.target_id=c.contact_id)
    GROUP BY c.contact_id ORDER BY min(c.rowid)`).bind(planId, streamId).all<{ id: string }>()).results.map(row => row.id);
}

/** The contacts an undo reverses next, last page first. */
export async function contactsToRestore(db: Database, streamId: string) {
  return (await db.prepare(`SELECT p.target_id AS id FROM ik_d1_stream_pages s JOIN ik_provenance p ON p.job_id=s.job_id WHERE s.stream_id=? AND p.reversed=0 AND p.target_kind='contact'
    ORDER BY s.ordinal DESC,p.ordinal DESC,p.effect_ordinal DESC`).bind(streamId).all<{ id: string }>()).results.map(row => row.id);
}
