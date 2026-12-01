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
  const holdout = await latestHoldout(db);
  const at = now.getTime();
  return holdout && at < holdout.endsAt ? holdout : null;
}

export async function isHeldOut(holdout: Pick<Holdout, 'seed' | 'percentage'>, contactId: string) {
  const digest = await sha256(`${holdout.seed}:${contactId}`);
  return Number.parseInt(digest.slice(0, 8), 16) < holdout.percentage / 100 * 0x1_0000_0000;
}
