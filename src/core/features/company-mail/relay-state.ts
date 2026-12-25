import type { Database } from '@/core/platform/db/client';
import { emailsPerCall, type RelayClient } from '@/core/platform/adapters/rer-company-mail';
import { sha256 } from '@/core/shared/ids';
import { createCompanyMailStore } from './store';

const optOutLifetimeMs = 15 * 60_000;
/** How many people the minute job asks the relay about each time: whether they confirmed a subscription. */
export const subscriberCallsPerTick = 10;

/** What Mango and the relay tell each other before mail may leave: the owner's switch and who said stop. */
export function createRelayState(database: Pick<Database, '$client'>, relay: RelayClient, contactHashSalt: string) {
  const store = createCompanyMailStore(database);
  /** One composed Worker request or queue batch does not look for new opt-outs again within this time. */
  let givenAt = 0;
  async function ask(emails: string[], messageIds: string[] = []) {
    const answer = await relay.outsideStatus(emails, messageIds), now = Date.now();
    await store.saveSwitch(answer.outside, now);
    if (emails.length) await store.saveOptOutAnswer(emails, answer.optedOut, now, answer.optedOutAt);
    return answer;
  }
  return {
    store, ask,
    /** The switch, read again when Mango's last answer is older than this. */
    async outside(maxAgeMs: number) {
      const known = await store.switchState();
      if (known && known.checkedAt > Date.now() - maxAgeMs) return known.outside;
      return (await ask([])).outside;
    },
    /** Gives the relay one call's worth of the people who said stop themselves. True when none are left to give. */
    async giveOptOuts() {
      if (givenAt > Date.now() - 30_000) return true;
      const unread = await store.stoppedWithoutHash(emailsPerCall);
      if (unread.length) await store.saveHashes(await Promise.all(unread.map(async row => ({ id: row.id, hash: await sha256(`${contactHashSalt}:${row.email}`) }))));
      // A stop that Mango learns of during the call is still to give.
      const readAt = Date.now(), waiting = await store.optOutsToGive(emailsPerCall);
      if (waiting.length) {
        await relay.giveOptOuts(waiting);
        await store.settleOptOuts(waiting.map(row => row.id), readAt);
      }
      if (unread.length === emailsPerCall || waiting.length === emailsPerCall) return false;
      givenAt = Date.now();
      return true;
    },
    /** Whether this person ever opted out of the company's mail, never older than the lifetime above. */
    async optedOut(email: string, recipientStepId: string): Promise<boolean> {
      let address = await store.address(email);
      if ((address?.optOutCheckedAt ?? 0) < Date.now() - optOutLifetimeMs) {
        const emails = await store.optOutBatch(email, recipientStepId, Date.now() - optOutLifetimeMs, emailsPerCall);
        const answer = await ask(emails);
        address = await store.address(email);
        if (!address) return answer.optedOut.includes(email);
      }
      return Boolean(address?.optOutSeenAt);
    },
  };
}
export type RelayState = ReturnType<typeof createRelayState>;
