import { resolveRecurringLocalInstant } from '@/core/features/lifecycle/schedule';

export const cadences = ['daily', 'weekly', 'monthly'] as const;
export type Cadence = typeof cadences[number];
const dayMs = 86_400_000;

export function occurrence(localSend: string, timezone: string) {
  const nextSendAt = resolveRecurringLocalInstant(localSend, timezone);
  return nextSendAt === undefined ? undefined : { nextLocalSend: localSend, nextSendAt, prepareAt: nextSendAt - dayMs };
}

export function nextOccurrence(schedule: { nextLocalSend: string; cadence: Cadence; anchorDay: number; timezone: string }) {
  // Use UTC here only as a calendar for the nominal wall clock. Resolve each
  // occurrence in its actual zone after applying the calendar arithmetic.
  const date = new Date(`${schedule.nextLocalSend}:00Z`);
  if (schedule.cadence === 'monthly') {
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + 1);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(schedule.anchorDay, lastDay));
  } else {
    date.setUTCDate(date.getUTCDate() + (schedule.cadence === 'weekly' ? 7 : 1));
  }
  const next = occurrence(date.toISOString().slice(0, 16), schedule.timezone);
  if (!next) throw new Error('Unable to resolve the next newsletter occurrence.');
  return next;
}
