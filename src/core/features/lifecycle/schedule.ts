import type { ApprovalCheck } from './campaign-repository';
import type { CampaignRevisionSnapshot, FrozenCandidate } from './types';

type LocalParts = { year: number; month: number; day: number; hour: number; minute: number };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string) {
  const cached = formatters.get(timeZone);
  if (cached) return cached;
  const result = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  if (formatters.size >= 64) formatters.delete(formatters.keys().next().value!);
  formatters.set(timeZone,result);
  return result;
}

function localParts(instant: Date, timeZone: string): LocalParts {
  const parts = Object.fromEntries(
    formatter(timeZone)
      .formatToParts(instant)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, Number(part.value)]),
  );
  return {
    year: parts.year,
    month: parts.month,
    day: parts.day,
    hour: parts.hour,
    minute: parts.minute,
  };
}

function sameParts(left: LocalParts, right: LocalParts) {
  return Object.keys(left).every((key) => left[key as keyof LocalParts] === right[key as keyof LocalParts]);
}

/** Format an instant for a datetime-local field in the supplied zone. */
export function localDateTime(instant: string, timeZone: string) {
  try { return localScheduleTime(new Date(instant), timeZone); } catch { return ''; }
}

export function isIanaTimeZone(timeZone: string) {
  if (/^[+-]/.test(timeZone)) return false;
  try {
    formatter(timeZone);
    return true;
  } catch {
    return false;
  }
}

export function localScheduleTime(instant: Date, timeZone: string) {
  const {year, month, day, hour, minute} = localParts(instant, timeZone);
  const pad = (part: number) => String(part).padStart(2, '0');
  return `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}`;
}

export const defaultSendByLocalTime = '23:59';

export function localDateAtTime(instant: Date, timeZone: string, time: string) {
  const {year, month, day} = localParts(instant, timeZone);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${time}`;
}

export function resolveLocalInstant(localDateTime: string, timeZone: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localDateTime);
  if (!match) return { status: 'invalid' as const, detail: 'Local time must use YYYY-MM-DDTHH:mm.' };
  if (!isIanaTimeZone(timeZone)) return { status: 'invalid' as const, detail: 'An IANA time zone is required.' };
  const target: LocalParts = {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
  };
  const center = Date.UTC(target.year, target.month - 1, target.day, target.hour, target.minute);
  const matches: Date[] = [];
  for (let offsetMinutes = -14 * 60; offsetMinutes <= 14 * 60; offsetMinutes += 15) {
    const instant = new Date(center + offsetMinutes * 60_000);
    if (sameParts(localParts(instant, timeZone), target)) matches.push(instant);
  }
  if (matches.length === 0) {
    return { status: 'nonexistent' as const, detail: `${localDateTime} does not exist in ${timeZone}.` };
  }
  if (matches.length > 1) {
    return {
      status: 'ambiguous' as const,
      detail: `${localDateTime} occurs more than once in ${timeZone}; choose a resolved UTC instant.`,
      choices: matches.map((item) => item.toISOString()),
    };
  }
  return { status: 'resolved' as const, instant: matches[0].toISOString() };
}

/** Use the earlier instant in an overlap and move forward by the size of a gap. */
export function resolveRecurringLocalInstant(local: string, timeZone: string) {
  const wallClock = new Date(`${local}:00Z`);
  if (!Number.isFinite(wallClock.getTime()) || wallClock.toISOString().slice(0, 16) !== local) return;
  const result = resolveLocalInstant(local, timeZone);
  if (result.status === 'resolved') return Date.parse(result.instant);
  if (result.status === 'ambiguous') return Date.parse(result.choices[0]);
  if (result.status !== 'nonexistent') return;

  const wallTime = (instant: Date) => {
    const { year, month, day, hour, minute } = localParts(instant, timeZone);
    return Date.UTC(year, month - 1, day, hour, minute);
  };
  const before = new Date(wallClock.getTime() - 2 * 86_400_000);
  const shifted = wallClock.getTime() - (wallTime(before) - before.getTime());
  if (wallTime(new Date(shifted)) > wallClock.getTime()) return shifted;
}

export function isInsideSmsWindow(now: Date, timeZone: string, startHour = 9, endHour = 20) {
  const parts = localParts(now, timeZone);
  return parts.hour >= startHour && parts.hour < endHour;
}

export function nextSmsWindow(now: Date, timeZone: string, startHour = 9) {
  for (let minutes = 15; minutes <= 48 * 60; minutes += 15) {
    const candidate = new Date(now.getTime() + minutes * 60_000);
    const parts = localParts(candidate, timeZone);
    if (parts.hour === startHour && parts.minute === 0) return candidate;
  }
  throw new Error(`Unable to resolve the next SMS window for ${timeZone}.`);
}

const hourMs = 3_600_000;
export const emailTimeZoneFreshnessDays = 365;
const recipientLocalLeadHours = 26;

type RecipientInstant = {scheduledAt: number; sendByAt: number};
type LocalStepPlan = RecipientInstant & {longestWindowMs: number; recipients: Map<string, RecipientInstant>};

function knownEmailZone(candidate: FrozenCandidate, now: number) {
  const email = candidate.channels.email;
  if (!email?.timeZone || !email.timeZoneEvidenceSource?.trim() || !email.timeZoneEvidenceAt) return;
  const recordedAt = email.timeZoneEvidenceAt.getTime();
  if (recordedAt <= now && now - recordedAt <= emailTimeZoneFreshnessDays * 24 * hourMs && isIanaTimeZone(email.timeZone)) {
    return email.timeZone;
  }
}

export function planRecipientLocalSteps(steps: CampaignRevisionSnapshot['steps'], candidates: FrozenCandidate[], now: Date) {
  const checks: ApprovalCheck[] = [];
  const schedule = new Map<string, LocalStepPlan>();
  const localSteps = steps.filter(step => step.scheduleMode === 'recipient-local');
  if (!localSteps.length) return {checks, schedule};

  const nowMs = now.getTime();
  const recipients = candidates.filter(candidate => candidate.channels.email)
    .map(candidate => ({id: candidate.contactId, zone: knownEmailZone(candidate, nowMs)}));
  const fallbackCount = recipients.filter(recipient => !recipient.zone).length;
  for (const step of localSteps) {
    if (!isIanaTimeZone(step.timezone) || !Number.isFinite(step.scheduledAt.getTime()) || !Number.isFinite(step.sendByAt.getTime())) continue;
    const prefix = `Step ${step.sequence}.`;
    checks.push({kind:'schedule.recipient-local-fallback', status:'passed', blocking:false,
      detail:`${prefix} ${fallbackCount} of ${recipients.length} eligible email recipients use the newsletter time zone (${step.timezone}).`});

    const send = localScheduleTime(step.scheduledAt, step.timezone);
    const deadline = localScheduleTime(step.sendByAt, step.timezone);
    const zoneTimes = new Map<string, RecipientInstant>();
    const invalid = new Set<string>(), elapsed = new Set<string>(), shortNotice = new Set<string>();
    let first = Infinity, last = -Infinity, longestWindowMs = 0;
    for (const zone of new Set(recipients.map(recipient => recipient.zone ?? step.timezone))) {
      const due = resolveLocalInstant(send, zone), end = resolveLocalInstant(deadline, zone);
      if (due.status !== 'resolved' || end.status !== 'resolved' || end.instant <= due.instant) {
        invalid.add(zone);
        continue;
      }
      const scheduledAt = Date.parse(due.instant), sendByAt = Date.parse(end.instant);
      if (scheduledAt <= nowMs) elapsed.add(zone);
      else if (scheduledAt - nowMs < recipientLocalLeadHours * hourMs) shortNotice.add(zone);
      zoneTimes.set(zone, {scheduledAt, sendByAt});
      first = Math.min(first, scheduledAt);
      last = Math.max(last, sendByAt);
      longestWindowMs = Math.max(longestWindowMs, sendByAt - scheduledAt);
    }
    if (invalid.size) checks.push({kind:'schedule.recipient-local-time', status:'blocked', blocking:true,
      detail:`${prefix} The send time or deadline cannot be resolved in ${[...invalid].sort().join(', ')}. Choose another local time.`});
    if (elapsed.size) checks.push({kind:'schedule.recipient-local-elapsed', status:'blocked', blocking:true,
      detail:`${prefix} The selected local send time has passed in ${[...elapsed].sort().join(', ')}. Choose a later time.`});
    if (shortNotice.size) checks.push({kind:'schedule.recipient-local-cutoff', status:'advisory', blocking:false,
      detail:`${prefix} Approval is inside the ${recipientLocalLeadHours}-hour cutoff for ${[...shortNotice].sort().join(', ')}. These zones may miss the selected send time.`});
    if (recipients.length && !invalid.size && !elapsed.size) {
      schedule.set(step.id, {scheduledAt:first, sendByAt:last, longestWindowMs, recipients:new Map(
        recipients.map(recipient => [recipient.id, zoneTimes.get(recipient.zone ?? step.timezone)!]),
      )});
    }
  }
  return {checks, schedule};
}
