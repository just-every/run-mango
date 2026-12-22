import type { AppConfig } from '@/core/shared/platform';

/** The company's own relay key, when it carries this Mango's newsletters: no separate marketing provider is connected,
 * and the key belongs to a Business tool. An app's sign-in key has no subscriber or repeat-safe sending. */
export function companyMailRelay(config: Pick<AppConfig, 'mailProvider' | 'authMail'>) {
  return config.mailProvider === 'rer' && config.authMail?.subscribeSiteKey ? config.authMail : undefined;
}
