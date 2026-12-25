import { createRelayClient, relayPartLimit, relaySubjectLimit } from '@/core/platform/adapters/rer-company-mail';
import type { Platform } from '@/core/shared/platform';
import type { ApprovalCheck } from '@/core/features/lifecycle/repository';
import type { EmailSize } from '@/core/features/campaigns/email-size';
import { companyMailRelay } from './connection';
import { createRelayState, subscriberCallsPerTick } from './relay-state';
import { marketingFrequencyWindowMs } from '@/core/features/lifecycle/policies';
import { localScheduleTime } from '@/core/features/lifecycle/schedule';
import { outsideOffWords } from './words';

/** Blocks only for people who need the owner's switch, so it is what the owner is asked about. */
export const outsideOffCheck = 'company-mail.outside';
/** Not known yet. Checking again answers it, and the owner is asked nothing. */
const uncheckedCheck = 'company-mail.unchecked';
const minute = 60_000, hour = 60 * minute, day = 24 * hour;
/** The relay's present pace for people outside the company, and the higher one for confirmed subscribers. */
const outsidePace = { hour: 200, day: 1000 }, subscriberPace = { hour: 1000, day: 5000 };
/** The minute job notices that room is open again a little after it opens. */
const reopening = 2 * minute;
const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`;

/** How long after the first copy the last of these people's copy leaves. Room opens again an hour, and a day, after it was used. */
function lastCopyAfter(count: number, pace: { hour: number; day: number }, perMinute: number) {
  if (!count) return 0;
  const hourly = Math.min(pace.hour, perMinute * 60), daily = Math.min(pace.day, hourly * 24);
  const days = Math.floor((count - 1) / daily), rest = count - days * daily, hours = Math.floor((rest - 1) / hourly);
  return days * (day + reopening) + hours * (hour + reopening) + Math.ceil((rest - hours * hourly) / perMinute) * minute;
}
/** Both routes draw on Mango's own pace, so together they also take at least the time it needs for everybody. */
const sendingTime = (outside: number, subscribers: number, perMinute: number) => Math.max(lastCopyAfter(outside, outsidePace, perMinute),
  lastCopyAfter(subscribers, subscriberPace, perMinute), Math.ceil((outside + subscribers) / perMinute) * minute);
const about = (time: number) => time < 90 * minute ? `${Math.max(1, Math.round(time / minute))} minutes` : `${Math.round(time / hour)} hours`;

/** Whether everybody's copy can leave between the send time and the send-by time, and a send-by time that is long enough. */
function paceCheck(routes: { outside: number; subscribers: number; unknown: number }, perMinute: number, window: SendWindow): ApprovalCheck {
  const { outside, subscribers, unknown } = routes, total = outside + subscribers + unknown, room = window.sendBy - window.opens, test = window.testMs ?? 0;
  // Nobody is taken for a subscriber before the relay has said so.
  const longest = test + sendingTime(outside + unknown, subscribers, perMinute), shortest = test + sendingTime(outside, subscribers + unknown, perMinute);
  const fits = longest <= room, feasible = new Date(Math.ceil((window.opens + longest + hour / 2) / hour) * hour);
  const sendBy = `${localScheduleTime(feasible, window.timeZone).replace('T', ' ')} (${window.timeZone})`;
  const pace = `Run Edit Run takes mail to at most ${outsidePace.hour} people outside your company an hour and ${outsidePace.day} a day, and to ${subscriberPace.hour} confirmed subscribers an hour and ${subscriberPace.day} a day. `
    + `This Mango hands over at most ${perMinute} a minute.`;
  const missed = 'Whoever still waits at the send-by time gets no letter.';
  const detail = fits ? `There is time for ${people(total)} before the send-by time, if no other mail goes out meanwhile. ${pace}`
    : shortest > room ? `${people(total)} need about ${about(longest)}, and the send window is shorter. ${missed} Set the send-by time to ${sendBy} or later, or split the audience. ${pace}`
      : `Mango is still asking Run Edit Run whether ${people(unknown)} of ${total} confirmed a subscription. If they did not, this letter needs about ${about(longest)}, and the send window is shorter. ${missed} `
        + `Check again in about ${about(Math.ceil(unknown / subscriberCallsPerTick) * minute)}, or set the send-by time to ${sendBy} or later. ${pace}`;
  return { kind: 'company-mail.pace', status: fits ? 'passed' : 'blocked', blocking: !fits, detail,
    sendingTime: { confirmed_subscribers: subscribers, outside_people: outside, not_known_yet: unknown, takes_about: about(longest),
      feasible_send_by: localScheduleTime(feasible, window.timeZone), time_zone: window.timeZone } };
}
/** Another issue still leaves near this one. They share the relay's room, and nobody gets two issues within the frequency window. */
function overlapCheck(emails: string[], other: { emails: string[]; until: number }, window: SendWindow): ApprovalCheck[] {
  const readers = new Set(emails), both = other.emails.filter(email => readers.has(email)).length, gap = both ? marketingFrequencyWindowMs('email') : 0;
  if (!other.emails.length || window.opens >= other.until + gap) return [];
  const time = (at: number) => `${localScheduleTime(new Date(at), window.timeZone).replace('T', ' ')} (${window.timeZone})`;
  return [{ kind: 'company-mail.overlap', status: 'advisory', blocking: false,
    detail: `${other.emails.length} ${other.emails.length === 1 ? 'copy' : 'copies'} of other mail from this Mango still wait and can leave until ${time(other.until)}. `
      + 'Both draw on the same hourly and daily room at Run Edit Run, so readers of either can miss it at its send-by time. '
      + (both ? `${people(both)} would get both. Whoever got the other less than ${gap / hour} hours before is left out of this one for good. ` : '')
      + `To keep them apart, set this send time to ${time(Math.ceil((other.until + gap) / hour) * hour)} or later.` }];
}
type SendWindow = { opens: number; sendBy: number; timeZone: string; testMs?: number };

/** What only the relay can say about sending this campaign: whether its people may be written to, its size and its pace. */
export async function companyMailChecks(platform: Pick<Platform, 'config' | 'database'>, input: {
  revisionId: string; emails: string[]; subjects: string[]; size?: EmailSize; window?: SendWindow;
}): Promise<ApprovalCheck[]> {
  const connection = companyMailRelay(platform.config);
  if (!connection) return [];
  const finding = (kind: string, passed: boolean, detail: string): ApprovalCheck => ({ kind, status: passed ? 'passed' : 'blocked', detail, blocking: !passed });
  const relay = createRelayClient({ apiKey: connection.apiKey, relayUrl: connection.relayUrl }), state = createRelayState(platform.database, relay, platform.config.contactHashSalt);
  const checks: ApprovalCheck[] = [];
  const tooLarge = input.size && Math.max(input.size.htmlBytes, input.size.textBytes) > relayPartLimit;
  checks.push(finding('company-mail.size', !tooLarge && input.subjects.every(subject => subject.length <= relaySubjectLimit),
    `Run Edit Run sends emails up to ${relayPartLimit / 1024} KB per part, with a subject up to ${relaySubjectLimit} characters.`));
  let outside: 'on' | 'off';
  try { outside = await state.outside(60_000); }
  catch { return [...checks, finding(uncheckedCheck, false, 'Run Edit Run did not answer, so Mango cannot tell whether this may be sent. Check again shortly.')]; }
  let routes = await state.store.routes(input.emails);
  if (routes.unknown.length) {
    // Ask now for a short list. The Cron works through a long one.
    await Promise.allSettled(routes.unknown.slice(0, 20).map(async email =>
      state.store.saveSubscriber(email, await relay.subscriberState(email) === 'confirmed', Date.now())));
    routes = await state.store.routes(input.emails);
  }
  const unread = routes.unknown.length;
  checks.push(outside === 'on' ? finding(outsideOffCheck, true, 'The owner has turned on mail to people outside the company.')
    : routes.outside ? finding(outsideOffCheck, false, `${people(routes.outside)} of ${input.emails.length} here did not confirm a subscription through Run Edit Run. ${outsideOffWords}`)
    : unread ? finding(uncheckedCheck, false, `Mango is still asking Run Edit Run whether ${people(unread)} confirmed a subscription. Check again in ${unread > subscriberCallsPerTick ? `${Math.ceil(unread / subscriberCallsPerTick)} minutes` : 'a minute'}.`)
    : finding(outsideOffCheck, true, 'Everyone here confirmed a subscription through Run Edit Run or was moved in with your list.'));
  if (input.window) checks.push(paceCheck({ outside: routes.outside, subscribers: input.emails.length - routes.outside - unread, unknown: unread }, platform.config.emailHandoffsPerMinute, input.window),
    ...overlapCheck(input.emails, await state.store.waitingCopies(input.revisionId, input.window.sendBy), input.window));
  return checks;
}
