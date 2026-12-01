import {flowStarters, type FlowStarterLibrary} from './starters';

export async function readFlowStarterLibrary(db: D1Database, now = Date.now()): Promise<FlowStarterLibrary> {
  const lookbackDays = 7;
  const since = now - lookbackDays * 86400000;
  const counts = await db.prepare(`
    SELECT
      (SELECT count(*) FROM consent_confirmations
        WHERE channel = 'email' AND confirmed_at >= ?1 AND confirmed_at <= ?2) AS welcome,
      (SELECT count(*) FROM source_records
        WHERE source_type = 'cart' AND occurred_at >= ?1 AND occurred_at <= ?2
          AND CASE WHEN json_valid(payload) THEN json_extract(payload, '$.observation') END = 'abandoned_checkout') AS "abandoned-checkout"
  `).bind(since, now).first<Record<typeof flowStarters[number]['id'], number>>();
  if (!counts) throw new Error('Could not calculate starter volume.');
  return {lookbackDays, starters: flowStarters.map(starter => ({...starter, weeklyEnrollments: counts[starter.id]}))};
}
