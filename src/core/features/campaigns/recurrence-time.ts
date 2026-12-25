import { defaultSendByLocalTime, localDateAtTime, localScheduleTime, resolveRecurringLocalInstant } from '@/core/features/lifecycle/schedule';
import { productConfig } from '@/ext/config';

export const cadences = ['daily', 'weekly', 'monthly'] as const;
export type Cadence = typeof cadences[number];
const dayMs = 86_400_000;
const shortestUsualWindowMs = 2 * 3_600_000;

/** A draft keeps the time that somebody chose between the letter's send and send-by times. The usual send-by time moves with the day. */
export function recurringSendBy(sendAt: number, timezone: string, letter?: { scheduledAt: number; sendByAt: number; timezone: string } | null) {
  const usual = productConfig.defaultSendByLocalTime ?? defaultSendByLocalTime;
  if (letter && localScheduleTime(new Date(letter.sendByAt), letter.timezone) !== localDateAtTime(new Date(letter.scheduledAt), letter.timezone, usual)) {
    return sendAt + letter.sendByAt - letter.scheduledAt;
  }
  // Nobody is there to correct a send-by time that comes before the send time or right after it, so the next day's is used.
  for (let day = sendAt; ; day += dayMs) {
    const sendBy = resolveRecurringLocalInstant(localDateAtTime(new Date(day), timezone, usual), timezone);
    if (sendBy !== undefined && sendBy - sendAt >= shortestUsualWindowMs) return sendBy;
  }
}

export function occurrence(localSend: string, nextSendAt: number) {
  return { nextLocalSend: localSend, nextSendAt, prepareAt: nextSendAt - dayMs };
}

type Calendar = { nextLocalSend: string; cadence: Cadence; anchorDay: number; timezone: string };

function offsetOccurrence(schedule: Calendar, periods: number) {
  // Use UTC here only as a calendar for the nominal wall clock. Resolve each
  // occurrence in its actual zone after applying the calendar arithmetic.
  const date = new Date(`${schedule.nextLocalSend}:00Z`);
  if (schedule.cadence === 'monthly') {
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + periods);
    const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(schedule.anchorDay, lastDay));
  } else {
    date.setUTCDate(date.getUTCDate() + periods * (schedule.cadence === 'weekly' ? 7 : 1));
  }
  const localSend = date.toISOString().slice(0, 16);
  const instant = resolveRecurringLocalInstant(localSend, schedule.timezone);
  if (instant === undefined) throw new Error('Unable to resolve the next newsletter occurrence.');
  return occurrence(localSend, instant);
}

export function nextOccurrence(schedule: Calendar & { nextSendAt: number }, after = schedule.nextSendAt) {
  // Jump near the current calendar position after an outage. Leave room for
  // different month lengths and offset changes, then compare resolved instants.
  const start = new Date(`${schedule.nextLocalSend}:00Z`), end = new Date(after);
  const months = (end.getUTCFullYear() - start.getUTCFullYear()) * 12 + end.getUTCMonth() - start.getUTCMonth();
  const days = (after - start.getTime()) / dayMs;
  let periods = Math.max(1, schedule.cadence === 'monthly' ? months - 1 : Math.floor((days - 2) / (schedule.cadence === 'weekly' ? 7 : 1)));
  let next = offsetOccurrence(schedule, periods);
  while (next.nextSendAt <= after) next = offsetOccurrence(schedule, ++periods);
  return next;
}
