import type { Database } from '@/core/platform/db/client';
import { marketingOccurrenceSql } from '@/core/features/lifecycle/marketing-history';
import { localDateTime } from '@/core/features/lifecycle/schedule';
import { calendarDay, calendarPeriod, type CalendarStep, type CalendarView } from './calendar';

type CalendarRow = Omit<CalendarStep, 'at' | 'day' | 'canReschedule'> & { at: number; canReschedule: number };

export async function readCampaignCalendar(database: Database, view: CalendarView, day: string | undefined, timezone: string, now: Date) {
  const today = localDateTime(now.toISOString(), timezone).slice(0, 10);
  const date = day ?? today;
  const { start, end } = calendarPeriod(view, date);
  // UTC bounds include every possible offset. Apply the exact civil range
  // after converting each recorded instant to the newsletter's zone.
  const from = Date.parse(calendarDay(start, -1));
  const until = Date.parse(calendarDay(end, 1));
  const rows = await database.$client.prepare(`
    WITH steps AS MATERIALIZED (
      SELECT c.id campaignId, r.id revisionId, s.id stepId, r.name, s.sequence, s.channel,
        c.state campaignState, r.state revisionState, s.scheduled_at scheduledAt, s.send_by_at sendByAt,
        d.state dispatchState, d.started_at startedAt,
        CASE WHEN d.started_at IS NOT NULL THEN (
          SELECT ${marketingOccurrenceSql} FROM recipient_steps
          WHERE revision_id = r.id AND step_id = s.id AND ${marketingOccurrenceSql} IS NOT NULL
          ORDER BY ${marketingOccurrenceSql} LIMIT 1
        ) END sentAt
      FROM campaigns c JOIN campaign_revisions r ON r.id = c.active_revision_id AND r.campaign_id = c.id
      JOIN campaign_steps s ON s.revision_id = r.id
      LEFT JOIN step_dispatches d ON d.step_id = s.id AND d.revision_id = r.id
      WHERE (r.state = 'approved' AND c.state IN ('scheduled', 'paused', 'dispatching')
        AND s.scheduled_at >= ? AND s.scheduled_at < ?)
        OR (d.started_at IS NOT NULL AND d.started_at < ?)
    )
    SELECT campaignId, revisionId, stepId, name, sequence, channel,
      CASE WHEN sentAt IS NOT NULL THEN 'sent' WHEN campaignState = 'paused' THEN 'paused'
        WHEN startedAt IS NOT NULL THEN 'dispatching' ELSE 'scheduled' END state,
      COALESCE(sentAt, scheduledAt) at,
      (sentAt IS NULL AND campaignState = 'scheduled'
        AND NOT EXISTS(SELECT 1 FROM step_dispatches d WHERE d.revision_id = steps.revisionId AND d.started_at IS NOT NULL)) canReschedule
    FROM steps
    WHERE (sentAt >= ? AND sentAt < ?)
      OR (sentAt IS NULL AND revisionState = 'approved' AND campaignState IN ('scheduled', 'paused', 'dispatching')
        AND (dispatchState IS NULL OR dispatchState <> 'completed') AND sendByAt > ? AND scheduledAt >= ? AND scheduledAt < ?)
    ORDER BY at, campaignId, sequence`)
    .bind(from, until, until, from, until, now.getTime(), from, until).all<CalendarRow>();

  const steps = rows.results.map(row => {
    const at = new Date(row.at).toISOString();
    return { ...row, at, day: localDateTime(at, timezone).slice(0, 10), canReschedule: Boolean(row.canReschedule) };
  }).filter(step => step.day >= start && step.day < end);
  return { timezone, today, date, steps };
}
