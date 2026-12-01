import {sha256} from '@/core/shared/ids';

export const globalHoldoutReason = 'global-holdout';
export const utcDayMs = 86_400_000;

export type Holdout = {
  id: number;
  seed: string;
  percentage: number;
  startedAt: number;
  endsAt: number;
};

export type HoldoutSettings = {
  percentage: number;
  endDate: string | null;
};

export function latestHoldout(db: D1Database) {
  return db.prepare(`SELECT id, seed, percentage, started_at AS startedAt, ends_at AS endsAt
    FROM global_holdouts ORDER BY id DESC LIMIT 1`).first<Holdout>();
}

export async function activeHoldout(db: D1Database, now: Date) {
  const at = now.getTime();
  return db.prepare(`SELECT id, seed, percentage, started_at AS startedAt, ends_at AS endsAt
    FROM global_holdouts WHERE started_at <= ?1 AND ends_at > ?1 ORDER BY id DESC LIMIT 1`)
    .bind(at).first<Holdout>();
}

export async function isHeldOut(holdout: Pick<Holdout, 'seed' | 'percentage'>, contactId: string) {
  const digest = await sha256(`${holdout.seed}:${contactId}`);
  return Number.parseInt(digest.slice(0, 8), 16) < holdout.percentage / 100 * 0x1_0000_0000;
}

export async function mergedIntoContact(db: D1Database, contactId: string, since: number) {
  const {results} = await db.prepare(`WITH RECURSIVE aliases(id) AS (
    VALUES (?1)
    UNION
    SELECT m.merged_contact_id FROM contact_merges m JOIN aliases a ON m.survivor_contact_id = a.id
    WHERE m.occurred_at >= ?2
  ) SELECT id FROM aliases WHERE id <> ?1`).bind(contactId, since).all<{id: string}>();
  return results.map(row => row.id);
}

export async function mergeSourcesBySurvivor(db: D1Database, since: number) {
  const {results} = await db.prepare(`SELECT survivor_contact_id AS survivor, merged_contact_id AS source
    FROM contact_merges WHERE occurred_at >= ?`).bind(since).all<{survivor: string; source: string}>();
  const sources = new Map<string, string[]>();
  for (const {survivor, source} of results) {
    const direct = sources.get(survivor) ?? [];
    direct.push(source);
    sources.set(survivor, direct);
  }
  return (contactId: string) => {
    const ids = new Set([contactId]);
    for (const id of ids) for (const source of sources.get(id) ?? []) ids.add(source);
    ids.delete(contactId);
    return ids;
  };
}

/** A holdout restriction survives a merge for the rest of its original window. */
export async function isContactHeldOut(holdout: Holdout, contactId: string, mergedIds: () => Iterable<string> | Promise<Iterable<string>>) {
  if (await isHeldOut(holdout, contactId)) return true;
  for (const id of await mergedIds()) if (await isHeldOut(holdout, id)) return true;
  return false;
}
