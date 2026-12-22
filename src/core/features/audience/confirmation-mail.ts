import type { Platform } from '@/core/shared/platform';
import { providerWait } from '../agent-door/mail-readiness';
import { sendingWait } from '../settings/sender-persistence';
import { relaySubscribeSiteKey } from './signup-security';

/** Whether Mango may mail a confirmation that no page visit started, and otherwise what stands in the way. */
export async function confirmationMail(platform: Platform) {
  const provider = await providerWait(platform);
  const ask_owner = provider?.stops.includes('signup_confirmations') ? provider.ask_owner : await sendingWait(platform);
  return { ask_owner, byForm: Boolean(relaySubscribeSiteKey(platform)) };
}
