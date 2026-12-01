export type CalendarView = 'week' | 'month';

export type CalendarStep = {
  campaignId: string;
  revisionId: string;
  stepId: string;
  name: string;
  sequence: number;
  channel: 'email' | 'sms';
  state: 'scheduled' | 'paused' | 'dispatching' | 'sent';
  at: string;
  day: string;
  canReschedule: boolean;
};

export type CampaignCalendar = {
  timezone: string;
  today: string;
  date: string;
  steps: CalendarStep[];
};

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '0001-01-01' || value >= '9999-01-01') return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().startsWith(value);
}

// Calendar dates are civil day labels. UTC arithmetic on the labels keeps a
// week seven days long even when the newsletter's UTC offset changes.
export function calendarDay(date: string, offset = 0) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

const weekday = (date: string) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;

export function calendarPeriod(view: CalendarView, date: string) {
  if (view === 'week') {
    const start = calendarDay(date, -weekday(date));
    return { start, end: calendarDay(start, 7), previous: calendarDay(start, -7), next: calendarDay(start, 7) };
  }
  const first = `${date.slice(0, 7)}-01`;
  const previous = `${calendarDay(first, -1).slice(0, 7)}-01`;
  const next = `${calendarDay(first, 31).slice(0, 7)}-01`;
  const start = calendarDay(first, -weekday(first));
  const end = calendarDay(next, (7 - weekday(next)) % 7);
  return { start, end, previous, next };
}

export function campaignCalendarPath(view: CalendarView, date?: string) {
  const query = new URLSearchParams({ view });
  if (date) query.set('date', date);
  return `/api/campaigns/calendar?${query}`;
}
