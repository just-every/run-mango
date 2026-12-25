import type { Platform } from '@/core/shared/platform';
import type { ApprovalCheck } from './campaign-repository';
import { flowMessage } from './flow-revisions';
import { marketingFrequencyWindowMs } from './policies';
import { localScheduleTime } from './schedule';
import { boundPolicy } from './transport-policy';

const minute = 60_000, hour = 60 * minute;
/** Mango hands over one letter after another and waits for each answer, so a letter costs this on top of the pace that is set. */
const answerTime = 1000;
/** One group of readers whose copies may leave from one moment until another. */
export type SendWindow = { opens: number; sendBy: number; timeZone: string; testMs?: number };

export const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`;
export const about = (time: number) => {
  const minutes = Math.max(1, Math.round(time / minute));
  return minutes === 1 ? '1 minute' : minutes < 90 ? `${minutes} minutes` : `${Math.round(time / hour)} hours`;
};
/** How many letters a minute this installation really hands over, when it may hand over this many. */
export const handoffsPerMinute = (allowed: number) => minute / (minute / allowed + answerTime);
/** The next full hour that leaves half an hour to spare. */
export const enoughUntil = (at: number) => new Date(Math.ceil((at + hour / 2) / hour) * hour);
export const localWords = (at: number, timeZone: string) => `${localScheduleTime(new Date(at), timeZone).replace('T', ' ')} (${timeZone})`;
export const missedWords = 'Whoever still waits at the send-by time gets no letter.';

/** What this installation may hand over in a minute: its own setting, or less where its mail account has a lower limit on record. */
export async function allowedPerMinute({ config }: Pick<Platform, 'config'>) {
  const policy = await boundPolicy(config.deliveryPolicies?.[config.mailProvider ?? 'resend'], config.mailProviderApiKey);
  return Math.min(config.emailHandoffsPerMinute, policy?.providerPerMinute ?? Infinity, policy?.carrierPerMinute ?? Infinity);
}

/** With the company's own mail account: whether Mango's own pace reaches everybody before their send-by time. What the
 * account itself takes in an hour or a day is not known here. */
export function ownPaceCheck(groups: Array<SendWindow & { people: number }>, step: { sendBy: number; timeZone: string }, allowed: number): ApprovalCheck {
  const total = groups.reduce((sum, group) => sum + group.people, 0), rate = handoffsPerMinute(allowed);
  let free = 0, busy = 0, late = -Infinity;
  // Readers in an earlier time zone go first, and the next ones queue behind them.
  for (const group of [...groups].sort((left, right) => left.opens - right.opens)) {
    const takes = Math.ceil(group.people / rate) * minute + (group.testMs ?? 0);
    free = Math.max(free, group.opens) + takes;
    busy += takes;
    late = Math.max(late, free - group.sendBy);
  }
  const fits = late <= 0, sendBy = enoughUntil(step.sendBy + late);
  const pace = `This Mango hands over at most ${allowed} a minute, one after another. Your mail account may have limits of its own for an hour or a day. Mango does not know them, so ask your mail provider.`;
  return { kind: 'schedule.pace', status: fits ? 'passed' : 'blocked', blocking: !fits,
    detail: fits ? `There is time for ${people(total)} before the send-by time, if no other mail goes out meanwhile. ${pace}`
      : `${people(total)} need about ${about(busy)}, and the send window is shorter. ${missedWords} Set the send-by time to ${localWords(sendBy.getTime(), step.timeZone)} or later, or split the audience. ${pace}`,
    sendingTime: { takes_about: about(busy), feasible_send_by: localScheduleTime(sendBy, step.timeZone), time_zone: step.timeZone } };
}

/** A series writes to some of these readers around this letter. The series waits for the letter, the letter does not wait for the series. */
export async function seriesNearCheck(platform: Pick<Platform, 'config' | 'database'>, emails: string[], window: SendWindow): Promise<ApprovalCheck[]> {
  const gap = marketingFrequencyWindowMs('email', platform.config), readers = new Set(emails);
  if (!gap) return [];
  const { results } = await platform.database.$client.prepare(`SELECT r.destination email,r.scheduled_at due FROM recipient_steps r
    WHERE r.transport_disposition='queued' AND r.channel='email' AND r.scheduled_at>?1 AND r.scheduled_at<?2 AND ${flowMessage('r.revision_id')}`)
    .bind(window.opens - gap, window.sendBy).all<{ email: string; due: number }>();
  const near = results.filter(row => readers.has(row.email)), count = new Set(near.map(row => row.email)).size;
  if (!count) return [];
  const due = near.map(row => row.due), first = due.reduce((a, b) => Math.min(a, b)), last = due.reduce((a, b) => Math.max(a, b));
  return [{ kind: 'schedule.series', status: 'advisory', blocking: false,
    detail: `${people(count)} on this list also ${count === 1 ? 'gets' : 'get'} a welcome letter or another series, with the next one due ${first === last ? `at ${localWords(first, window.timeZone)}` : `between ${localWords(first, window.timeZone)} and ${localWords(last, window.timeZone)}`}. `
      + `Whoever gets that one less than ${gap / hour} hours before this letter is left out of this letter for good. Tell the owner if this letter must reach them too.` }];
}

/** Another issue still waits near this one. They share the room there is, and nobody gets two issues within the frequency window. */
export async function overlapCheck(platform: Pick<Platform, 'config' | 'database'>, campaignId: string, emails: string[], window: SendWindow): Promise<ApprovalCheck[]> {
  if (!emails.length) return [];
  const gap = marketingFrequencyWindowMs('email', platform.config);
  // A letter to each reader's own time keeps the reader's moment, any other the step's. Series are left out: people join them one by one.
  const { results } = await platform.database.$client.prepare(`SELECT r.destination email,COALESCE(r.scheduled_at,s.scheduled_at) due,r.send_by_at until
    FROM recipient_steps r JOIN campaign_steps s ON s.id=r.step_id
    WHERE r.transport_disposition='queued' AND r.channel='email' AND r.campaign_id<>?1 AND r.send_by_at>?2
      AND r.send_by_at+?3>?4 AND COALESCE(r.scheduled_at,s.scheduled_at)<?5+?3 AND NOT ${flowMessage('r.revision_id')}`)
    .bind(campaignId, Date.now(), gap, window.opens, window.sendBy).all<{ email: string; due: number; until: number }>();
  if (!results.length) return [];
  const readers = new Set(emails), both = results.filter(row => readers.has(row.email)).length;
  const from = results.reduce((first, row) => Math.min(first, row.due), Infinity), until = results.reduce((last, row) => Math.max(last, row.until), 0);
  const together = from < window.sendBy && until > window.opens;
  if (!both && !together) return [];
  const apart = both ? gap : 0, before = Math.floor((from - apart) / hour) * hour;
  return [{ kind: 'schedule.overlap', status: 'advisory', blocking: false,
    detail: `${results.length} ${results.length === 1 ? 'copy' : 'copies'} of other letters from this Mango still wait. They can leave from ${localWords(from, window.timeZone)} until ${localWords(until, window.timeZone)}. `
      + (together ? 'Both share what can leave in a minute, an hour and a day, so readers of either can miss it at its send-by time. ' : '')
      + (both ? `${people(both)} would get both. Whoever gets one less than ${gap / hour} hours after the other is left out of the later one for good. ` : '')
      + `To keep them apart, set this send time to ${localWords(Math.ceil((until + apart) / hour) * hour, window.timeZone)} or later`
      + (before > window.opens ? `, or this send-by time to ${localWords(before, window.timeZone)} or earlier.` : '.') }];
}
