import type { Platform } from '@/core/shared/platform';
import { providerWait } from '../agent-door/mail-readiness';
import { sendingWait } from '../settings/sender-persistence';
import { landingBlocker } from './landing-pages/publication';
import { relaySubscribeSiteKey } from './signup-security';

/** Whether Mango may mail a confirmation that no page visit started, and otherwise what stands in the way. */
export async function confirmationMail(platform: Platform) {
  const provider = await providerWait(platform);
  const ask_owner = provider?.stops.includes('signup_confirmations') ? provider.ask_owner : await sendingWait(platform);
  return { ask_owner, byForm: Boolean(relaySubscribeSiteKey(platform)) };
}

/** Where a reader signs up themselves. A page that cannot take a sign-up now is named as such. */
export async function signupPage(platform: Platform) {
  const signup_url = `${platform.config.publicBaseUrl.origin}/subscribe`, { ask_owner } = await confirmationMail(platform);
  const blocker = ask_owner ?? landingBlocker(platform, true)?.detail;
  return blocker ? { signup_url, signup_page: 'blocked', ask_owner: `The signup page cannot take sign-ups yet, so do not send its link. ${blocker}` } : { signup_url };
}
