import type { AppConfig } from '@/core/shared/platform';
import { authoredBody, derivedTextLayout, htmlToText } from '@/core/features/campaigns/authoring-content';
import { companyMailRelay } from './connection';

/** The relay adds the company's postal address and unsubscribe link to this mail, so Mango leaves its own out. */
export const relayAddsFooter = (config: Pick<AppConfig, 'mailProvider' | 'authMail'>) => Boolean(companyMailRelay(config));

const gone = '\u0000';
const unsubscribeAnchor = /<a\b[^>]*\bhref="\{\{unsubscribe_url\}\}"[^>]*>[\s\S]*?<\/a>/g;
const emptied = /<(p|div)\b[^>]*>(?:\s|&nbsp;|\u0000)*\u0000(?:\s|&nbsp;|\u0000)*<\/\1>/g;

/** The saved body without its managed footer, or the owner's own arrangement of the same two elements. */
export function withoutFooter(revision: { emailBody: string; emailText: string }) {
  const emailBody = authoredBody(revision.emailBody).replace(unsubscribeAnchor, gone).replaceAll('{{physical_address}}', gone)
    .replace(emptied, '').replaceAll(gone, '');
  // Removing whole lines from a previously generated part could lose words
  // that shared a line with a footer token. Keep the saved layout instead.
  const layout = derivedTextLayout(revision.emailBody, revision.emailText);
  const emailText = layout ? htmlToText(emailBody, layout)
    : revision.emailText.split('\n').filter(line => !/\{\{(?:unsubscribe_url|physical_address)\}\}/.test(line)).join('\n').trim();
  return { emailBody, emailText };
}
