import type { Database } from '@/core/platform/db/client';
import { marketingHistory, marketingHistorySql, type MarketingHistoryRow } from './marketing-history';
import type { Channel } from './types';

/** One request-local read of the same frequency evidence used at handoff. */
export async function audienceMarketingHistory(database: Database, contactIds: string[], channels: Channel[]) {
  const history = new Map<string, ReturnType<typeof marketingHistory>>();
  if (!contactIds.length || !channels.length) return history;
  const rows = await database.$client.prepare(`SELECT contact_id, channel, ${marketingHistorySql}
    FROM recipient_steps
    WHERE contact_id IN (SELECT value FROM json_each(?))
      AND channel IN (SELECT value FROM json_each(?))
    GROUP BY contact_id, channel`)
    .bind(JSON.stringify([...new Set(contactIds)]), JSON.stringify(channels))
    .all<{contact_id: string; channel: Channel} & MarketingHistoryRow>();
  for (const row of rows.results) {
    history.set(`${row.contact_id}:${row.channel}`, marketingHistory(row));
  }
  return history;
}
