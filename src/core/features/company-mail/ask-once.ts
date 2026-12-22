import type { Database } from '@/core/platform/db/client';
import { localScheduleTime } from '@/core/features/lifecycle/schedule';
import { newsletterTimeZone } from '@/core/features/settings/newsletter-time-zone';
import { createCompanyMailStore } from './store';
import { outsideSwitchPlace } from './words';

/** The first draft or review that needs the switch carries the one request to the owner. Every later one says when
 * that was, so no agent asks again. */
export async function askOnce(database: Pick<Database, '$client'>) {
  const store = createCompanyMailStore(database), known = await store.switchState();
  if (known?.outside !== 'off') return undefined;
  const now = Date.now(), first = await store.recordAsk(now);
  const askedAt = new Date(first ? now : (await store.switchState())?.askedAt ?? now);
  const { timeZone } = await newsletterTimeZone(database.$client);
  return { ask_now: first, asked_at: askedAt.toISOString(), where: outsideSwitchPlace,
    next: first ? `Ask the owner once to turn on ${outsideSwitchPlace}. No agent can. Keep this draft and review it again after they do.`
      : `Mango gave this one request to an agent on ${localScheduleTime(askedAt, timeZone).slice(0, 10)} (${timeZone}). If the owner has it, do not ask again. Keep this draft and review it later.` };
}
