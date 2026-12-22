import type { Platform } from '@/core/shared/platform';
import { senderEmail } from '@/core/features/settings/sender-validation';

const unread = /^(?:no|do-?not|dont)[-_.]?reply\b/i;

/** The reply address a signup page may show anyone, or undefined. Mango falls back to an owner's sign-in address when
 * nobody set one, so an address anyone signs in with stays off public pages. Load the sender settings first. */
export async function publicReplyAddress(platform: Pick<Platform, 'config' | 'database'>) {
  const parsed = senderEmail.safeParse(platform.config.mailSender.replyToEmail);
  if (!parsed.success || unread.test(parsed.data)) return undefined;
  const address = parsed.data, lower = address.toLowerCase();
  if (platform.config.initialOperatorEmails.some(email => email.toLowerCase() === lower)) return undefined;
  const signsIn = await platform.database.$client.prepare('SELECT 1 FROM operators WHERE lower(email)=? UNION ALL SELECT 1 FROM oa_operators WHERE lower(email)=? LIMIT 1')
    .bind(lower, lower).first();
  return signsIn ? undefined : address;
}
