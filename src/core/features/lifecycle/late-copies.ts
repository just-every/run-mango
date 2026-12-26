import { outsidePace, reopening, subscriberPace } from '@/core/features/company-mail/approval';
import { companyMailRelay } from '@/core/features/company-mail/connection';
import type { Platform } from '@/core/shared/platform';
import { flowMessage } from './flow-revisions';
import { marketingFrequencyWindowMs } from './policies';
import { schedulerObservation } from './scheduler-observation';
import { allowedPerMinute, enoughUntil, handoffsPerMinute, localWords, missedWords } from './send-window';

const minute = 60_000, hour = 60 * minute, day = 24 * hour;
/** The minute job can miss a few runs and catch up. After this long it counts as stopped. */
const stoppedAfter = 15 * minute;

/** A reader can leave while their copy is still queued. Use the same subscription check for the warning, decision and write. */
const waitingCopy = `r.channel='email' AND r.transport_disposition='queued' AND r.handoff_started_at IS NULL
  AND r.provider_message_id IS NULL AND r.subject_test_variant IS NULL
  AND EXISTS (SELECT 1 FROM contacts ct WHERE ct.id=r.contact_id AND ct.email_status='subscribed')`;

/** The warning also counts missed copies. Only a deadline strictly between now and the proposed time can move. */
export const extendableCopy = `${waitingCopy} AND r.send_by_at>? AND r.send_by_at<?`;

/** One letter with waiting copies that cannot all leave before their send-by time, or may not because the minute job has stopped: then wouldMiss is 0. */
export type LateLetter = {
  campaignId: string; revisionId: string; stepId: string; name: string; timeZone: string;
  waiting: number; wouldMiss: number; sendBy: string;
  /** The end the whole letter has now. Another yes gives it another one. */
  deadline: number;
  /** A send-by time that reaches everybody who can still be reached, or null when the time has passed for all of them. */
  later: { at: string; words: string } | null;
  says: string;
};

type Route = 'outside' | 'list';
type Group = { campaign: string; revision: string; step: string; name: string; zone: string; deadline: number; until: number; due: number; subscriber: number; copies: number };
type Room = { interval: number; opens: Record<Route, number>; left?: Record<Route, number[]> };

/** Lets the waiting copies leave in turn, as fast as Mango's own pace and the relay's limits allow from now on. */
function leave(groups: Group[], room: Room, now: number, inTime: boolean) {
  const lines = { outside: [] as Group[], list: [] as Group[] };
  for (const group of groups) lines[room.left && group.subscriber ? 'list' : 'outside'].push({ ...group });
  const left = { outside: [...room.left?.outside ?? []], list: [...room.left?.list ?? []] };
  const turn = (route: Route) => {
    const next = lines[route][0];
    if (!next) return Infinity;
    const sent = left[route], pace = route === 'list' ? subscriberPace : outsidePace;
    const after = (count: number, time: number) => room.left && sent.length >= count ? sent[sent.length - count]! + time + reopening : 0;
    return Math.max(clock, next.due, room.opens[route], after(pace.hour, hour), after(pace.day, day));
  };
  const steps = new Map<string, { missed: number; last: number }>();
  let clock = now;
  for (;;) {
    const outside = turn('outside'), list = turn('list'), route = list < outside ? 'list' as const : 'outside' as const, at = Math.min(outside, list);
    if (at === Infinity) return steps;
    const next = lines[route][0]!, step = steps.get(next.step) ?? { missed: 0, last: 0 };
    steps.set(next.step, step);
    if (inTime && at >= next.until) { step.missed += next.copies; lines[route].shift(); continue; }
    step.last = at; clock = at + room.interval; left[route].push(at);
    if (!--next.copies) lines[route].shift();
  }
}

/** What more time costs: nobody gets two letters within the frequency window, so a reader who gets this one late can lose the next. */
export async function nextLetter(db: D1Database, step: string, now: number, sendBy: number) {
  const gap = marketingFrequencyWindowMs('email');
  const row = await db.prepare(`SELECT count(DISTINCT r.id) readers FROM recipient_steps r
    JOIN recipient_steps o ON o.contact_id=r.contact_id AND o.campaign_id<>r.campaign_id AND o.channel='email' AND o.transport_disposition='queued'
    JOIN campaign_steps s ON s.id=o.step_id
    WHERE r.step_id=? AND ${extendableCopy} AND COALESCE(o.scheduled_at,s.scheduled_at)<? AND o.send_by_at>r.send_by_at AND NOT ${flowMessage('o.revision_id')}`)
    .bind(step, now, sendBy, sendBy + gap).first<{ readers: number }>();
  return row?.readers ? `${row.readers} of them also ${row.readers === 1 ? 'waits' : 'wait'} for another letter that can leave less than ${gap / hour} hours after that time. `
    + 'Whoever gets this letter that late is left out of the other one for good.' : null;
}

/** Every letter that cannot reach everybody before its send-by time, read from the queue itself, as if the minute job ran
 * again right now. While that job has stopped, also every letter whose time is less than two days away. */
export async function lateLetters(platform: Pick<Platform, 'config' | 'database'>, now = Date.now()): Promise<LateLetter[]> {
  const db = platform.database.$client;
  // Readers who left meanwhile get no copy, so they miss nothing. Letters share the pace, so all of them count.
  const { results } = await db.prepare(`SELECT r.campaign_id campaign,r.revision_id revision,r.step_id step,v.name,s.timezone zone,
      COALESCE(s.dispatch_until,s.send_by_at) deadline,r.send_by_at until,MAX(COALESCE(r.next_attempt_at,0),COALESCE(r.scheduled_at,s.scheduled_at))/${minute}*${minute} due,COALESCE(m.subscriber,0) subscriber,count(*) copies
    FROM recipient_steps r JOIN campaigns c ON c.id=r.campaign_id AND c.active_revision_id=r.revision_id AND c.state IN ('scheduled','dispatching','paused')
    JOIN campaign_revisions v ON v.id=r.revision_id JOIN campaign_steps s ON s.id=r.step_id
    LEFT JOIN contact_email_addresses a ON a.email=r.destination LEFT JOIN company_mail_addresses m ON m.address_id=a.id
    WHERE ${waitingCopy} AND NOT ${flowMessage('r.revision_id')}
    GROUP BY 3,7,8,9 ORDER BY due,until`).all<Group>();
  if (!results.length) return [];
  const room: Room = { interval: minute / handoffsPerMinute(await allowedPerMinute(platform)), opens: { outside: 0, list: 0 } };
  if (companyMailRelay(platform.config)) {
    const [sent, holds] = await db.batch<{ route: Route; at: number }>([
      db.prepare('SELECT route,accepted_at at FROM company_mail_sends WHERE accepted_at>? ORDER BY accepted_at').bind(now - day),
      db.prepare('SELECT route,held_until at FROM company_mail_holds WHERE held_until>?').bind(now),
    ]);
    room.left = { outside: [], list: [] };
    for (const { route, at } of sent!.results) room.left[route].push(at);
    for (const { route, at } of holds!.results) room.opens[route] = at;
  }
  const open = results.filter(group => group.until > now), inTime = leave(open, room, now, true);
  const missed = (step: string) => results.filter(group => group.step === step && group.until <= now).reduce((sum, group) => sum + group.copies, 0) + (inTime.get(step)?.missed ?? 0);
  // Nobody knows when a job that has stopped runs again. Copies that are due then need more time early, while somebody can still allow it.
  const { state, lastTickAt } = await schedulerObservation(db).read(new Date(now)), last = Date.parse(lastTickAt ?? '');
  // A letter that has begun can go on through the queue without the job. It counts as stopped when nothing of it left either.
  const stopped = state === 'overdue' && now - last > stoppedAfter && !Object.values(room.opens).some(opens => opens > now), spare = stopped ? 2 * day : 0;
  const leaving = new Set(stopped ? (await db.prepare('SELECT DISTINCT step_id step FROM recipient_steps WHERE handoff_started_at>?').bind(now - stoppedAfter).all<{ step: string }>()).results.map(row => row.step) : []);
  const atRisk = (step: string) => stopped && !leaving.has(step) && open.some(group => group.step === step && group.due <= now)
    && Math.min(...open.filter(group => group.step === step).map(group => group.until)) - inTime.get(step)!.last < spare;
  const late = [...new Set(results.map(group => group.step))].filter(step => missed(step) || atRisk(step));
  if (!late.length) return [];
  const everybody = leave(open, room, now, false);
  return Promise.all(late.map(async step => {
    const copies = results.filter(group => group.step === step), { campaign, revision, name, zone, deadline } = copies[0]!, reachable = copies.filter(group => group.until > now);
    const waiting = copies.reduce((sum, group) => sum + group.copies, 0), wouldMiss = missed(step), inReach = waiting - wouldMiss;
    // A reader in a later time zone can have a later time of their own, so one group's time can have passed while the others still wait.
    const tooEarly = Boolean(inTime.get(step)?.missed), helps = tooEarly || atRisk(step);
    const sendBy = Math.min(...copies.filter(group => (group.until > now) === helps).map(group => group.until));
    const enough = helps ? enoughUntil(Math.max(everybody.get(step)!.last, sendBy) + spare).getTime() : null;
    const later = enough === null ? null : { at: new Date(enough).toISOString(), words: localWords(enough, zone) };
    const next = enough === null ? null : await nextLetter(db, step, now, enough);
    return { campaignId: campaign, revisionId: revision, stepId: step, name, timeZone: zone, waiting, wouldMiss, deadline,
      sendBy: new Date(sendBy).toISOString(), later,
      says: later === null ? `The send-by time ${localWords(sendBy, zone)} passed while ${wouldMiss} of ${waiting} waiting ${waiting === 1 ? 'copy' : 'copies'} had not left. Mango does not send ${wouldMiss === 1 ? 'it' : 'them'} any more.`
        : !tooEarly ? `${wouldMiss ? `For ${wouldMiss} of ${waiting} waiting ${waiting === 1 ? 'copy' : 'copies'} the send-by time has passed, and Mango does not send ${wouldMiss === 1 ? 'it' : 'them'} any more. ` : ''}`
          + `Mango has not looked for letters to send since ${localWords(last, zone)}, and ${inReach} ${inReach === 1 ? 'copy waits' : 'copies wait'}. If it does not run again well before the send-by time ${localWords(sendBy, zone)}, not everybody gets this letter. ${missedWords} `
          + `A send-by time of ${later.words} gives two days more.${next ? ` ${next}` : ''}`
        : `${wouldMiss} of ${waiting} waiting ${waiting === 1 ? 'copy' : 'copies'} cannot leave before the send-by time ${localWords(sendBy, zone)}, even if sending goes on from now. ${missedWords} `
          + `A send-by time of ${later.words} leaves enough time for ${reachable.length === copies.length ? 'everybody' : 'everybody whose time has not passed'}.${next ? ` ${next}` : ''}` };
  }));
}
