const day = 86_400_000, rowsPerRun = 5000;
/** CONT-036: how long the Shopify observation log keeps a row. */
export const observationLogDays = 30;

/** Clears observations older than the promised period, also for a shop that is no longer connected. Withdrawal records
 * and receipts stay, so a replay is still refused. A long backlog is cleared over several Cron runs. */
export async function expireObservations(db: D1Database, now = Date.now()) {
  const cutoff = now - observationLogDays * day;
  const channels = (await db.prepare('SELECT id,coverage_start,retention_start FROM commerce_channels').all<{id: string; coverage_start: number; retention_start: number}>()).results;
  for (const channel of channels) {
    const oldest = await db.prepare('SELECT received_at FROM commerce_observations WHERE channel=? ORDER BY sequence LIMIT 1').bind(channel.id).first<{received_at: number}>();
    const floor = Math.max(channel.coverage_start, cutoff), expired = !!oldest && oldest.received_at < cutoff;
    // Every channel update asks audiences to look again, so a quiet log is left alone.
    if (!expired && channel.retention_start <= floor) continue;
    await db.batch([
      // A completed replay read every row received a day before it ended: its range is never older than that.
      db.prepare(`UPDATE commerce_channels SET evidence_start=?2 WHERE id=?1 AND EXISTS (
        SELECT 1 FROM (SELECT source_type,received_at FROM commerce_observations WHERE channel=?1 ORDER BY sequence LIMIT ?3) o
        WHERE o.received_at<?2 AND NOT EXISTS (SELECT 1 FROM commerce_source_coverage c WHERE c.source_type=o.source_type
          AND c.channel_id=?1 AND c.mode='observations' AND o.received_at<c.completed_at-?4))`).bind(channel.id, cutoff, rowsPerRun, day),
      db.prepare('UPDATE commerce_channels SET retention_start=? WHERE id=?').bind(floor, channel.id),
      db.prepare(`DELETE FROM commerce_observations WHERE received_at<?2 AND sequence IN
        (SELECT sequence FROM commerce_observations WHERE channel=?1 ORDER BY sequence LIMIT ?3)`).bind(channel.id, cutoff, rowsPerRun),
    ]);
  }
}
