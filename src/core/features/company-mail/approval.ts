import { createRelayClient, relayPartLimit, relaySubjectLimit } from '@/core/platform/adapters/rer-company-mail';
import type { Platform } from '@/core/shared/platform';
import type { ApprovalCheck } from '@/core/features/lifecycle/repository';
import type { EmailSize } from '@/core/features/campaigns/email-size';
import { companyMailRelay } from './connection';
import { createRelayState } from './relay-state';
import { companyMailWaits, outsideOffWords } from './words';

/** Blocks only for people who need the owner's switch, so it is what the owner is asked about. */
export const outsideOffCheck = 'company-mail.outside';
/** Not known yet. Checking again answers it, and the owner is asked nothing. */
const uncheckedCheck = 'company-mail.unchecked';
const hour = 3_600_000, day = 24 * hour;
/** The relay's present pace for people outside the company. Subscribers have their own, higher one. */
const outsideAnHour = 200, outsideADay = 1000;
const capacity = (windowMs: number) => Math.floor(windowMs / day) * outsideADay + Math.min(outsideADay, Math.ceil((windowMs % day) / hour) * outsideAnHour);
const people = (count: number) => `${count} ${count === 1 ? 'person' : 'people'}`;

/** What only the relay can say about sending this campaign: whether its people may be written to, its size and its pace. */
export async function companyMailChecks(platform: Pick<Platform, 'config' | 'database'>, input: {
  emails: string[]; subjects: string[]; size?: EmailSize; windowMs: number;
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
    : unread ? finding(uncheckedCheck, false, `Mango is still asking Run Edit Run whether ${people(unread)} confirmed a subscription. Check again in ${unread > 10 ? `${Math.ceil(unread / 10)} minutes` : 'a minute'}.`)
    : finding(outsideOffCheck, true, 'Everyone here confirmed a subscription through Run Edit Run or was moved in with your list.'));
  const fits = routes.outside <= capacity(input.windowMs);
  checks.push(finding('company-mail.pace', fits, fits ? companyMailWaits['company-mail-limit']
    : `Run Edit Run sends to at most ${outsideAnHour} people outside your company an hour and ${outsideADay} a day. ${people(routes.outside)} here need a longer send window: set a later send-by time, or split the audience.`));
  return checks;
}
