import {htmlToText} from './authoring-content';
import {selectConditionalEmail, ConditionalEmailError, type BranchSelection} from './conditional-email';
import {catalogBlocks,decodeCatalogBlock,insertCatalogHtml,CatalogUnavailable,type CatalogRenderings} from './catalog-blocks';
import {analyticsUrl,type AnalyticsContext} from '@/core/features/settings/analytics-policy';
import {mobileEnvelope,mobileDocument} from './email-mobile';
import {rewriteTextLinks,textLinkDestinations} from './message-links';
import { escapeHtml } from './email-html-policy';
import { parsePersonalisationToken as parseToken } from './authoring-tokens';
export type MessageRevision = {
  utmPolicyJson?:string|null; name?:string; id?:string;
  emailSubject: string; emailBody: string; emailText: string; preheader: string; smsBody: string; physicalAddress: string;
};
export function selectMessageRevision<T extends Pick<MessageRevision,'emailBody'|'emailText'>>(revision: T, branches?: BranchSelection): T {
  const emailBody = selectConditionalEmail(revision.emailBody, branches);
  return emailBody === revision.emailBody ? revision : {...revision, emailBody, emailText: htmlToText(emailBody)};
}
export const messageRendererVersion = 'mango-message-v2';
function personalisationValue(values: Record<string, string | null | undefined>, key: string | undefined) {
  return key && Object.hasOwn(values, key) && typeof values[key] === 'string' ? values[key] : undefined;
}
/** Unique authored keys whose values use a fallback in this channel's content. */
export function messageFallbackKeys(revision: MessageRevision, channel: 'email' | 'sms', values: Record<string, string | null | undefined>): string[] {
  const templates = channel === 'email' ? [revision.emailSubject, revision.preheader, revision.emailBody, revision.emailText] : [revision.smsBody];
  const keys = new Set<string>();
  for (const template of templates) {
    for (const match of template.matchAll(/\{\{([\s\S]*?)\}\}/g)) {
      const parsed = parseToken(match[1]);
      if (parsed?.key && !personalisationValue(values, parsed.key)) keys.add(parsed.key);
    }
  }
  return [...keys];
}
/** Merge tags written for another email tool (`*|NAME|*`). Mango never guesses their meaning. */
export function foreignMergeTags(template: string) {
  return [...new Set(template.match(/\*\|[^|*\s][^|]{0,80}?\|\*/g) ?? [])];
}
export function invalidPersonalisation(template: string) {
  const invalid: string[] = foreignMergeTags(template).map(tag => `Unrecognised merge tag ${tag}`);
  const remainder = template.replace(/\{\{([\s\S]*?)\}\}/g, (match, token: string) => {
    if (!parseToken(token)) invalid.push(match);
    return '';
  });
  if (remainder.includes('{{') || remainder.includes('}}')) invalid.push('Unbalanced personalisation delimiter');
  return invalid;
}
/** Generated CSS is verified independently and is never a personalisation template. */
export function invalidMessagePersonalisation(revision:Pick<MessageRevision,'emailSubject'|'preheader'|'emailBody'|'emailText'|'smsBody'>) {
  let body = revision;
  try { body = selectMessageRevision(revision, 'all'); }
  catch (error) { if (!(error instanceof ConditionalEmailError)) throw error; }
  return [revision.emailSubject,revision.preheader,mobileEnvelope(body.emailBody).body,body.emailText,revision.smsBody].flatMap(invalidPersonalisation);
}
/** Pure rendering: no capabilities, writes, contacts or network are acquired here. */
export function renderMessageContent(revision: MessageRevision, options: {
  branches?: BranchSelection; catalog?:CatalogRenderings; catalogDiagnostics?:boolean; analytics?:AnalyticsContext; values?: Record<string, string | null | undefined>; unsubscribeUrl: string; rewrittenLinks?: ReadonlyMap<string, string>;
}) {
  revision = selectMessageRevision(revision, options.branches);
  const chosen=catalogBlocks(revision.emailBody);
  if(chosen.length&&(!options.catalog||chosen.some(row=>!options.catalog![row.key])))throw new CatalogUnavailable();
  const values = options.values ?? {};
  const render = (template: string, html = false, catalogText = false) => {
    const encode = html ? escapeHtml : (value: string) => value;
    // One pass prevents contact values and fallbacks from introducing new managed tokens.
    return template.replace(/\{\{([\s\S]*?)\}\}|MANGO_CATALOG_([A-Za-z0-9+/]+={0,2})/g, (match, token: string|undefined, key:string|undefined) => {
      if(key){if(!catalogText||!decodeCatalogBlock(key))return match;const value=options.catalog?.[key];if(!value)throw new CatalogUnavailable();return value.text;}
      const parsed = parseToken(token!);
      if (!parsed) return match;
      const value = personalisationValue(values, parsed.key);
      return encode(parsed.managed === 'unsubscribe_url' ? options.unsubscribeUrl : parsed.managed === 'physical_address' ? revision.physicalAddress : value || parsed.fallback!);
    });
  };
  const replaceTextLinks = (text:string,channel:'email'|'sms') => {const links=new Map(textLinkDestinations(text).map(url=>[url,analyticsUrl(url,options.analytics,channel)]));for(const [url,target] of options.rewrittenLinks??[])links.set(url,target);return rewriteTextLinks(text,links);};
  const personalHtml=render(revision.emailBody,true);
  const html = (chosen.length?insertCatalogHtml(personalHtml,options.catalog!,options.catalogDiagnostics):personalHtml).replace(/\bhref\s*=\s*(["'])(.*?)\1/gi, (attribute, quote: string, url: string) => {
    const decoded=url.replaceAll('&amp;', '&');
    const replacement = options.rewrittenLinks?.get(decoded)??analyticsUrl(decoded,options.analytics,'email');
    return replacement ? `href=${quote}${escapeHtml(replacement)}${quote}` : attribute;
  });
  const preheader = render(revision.preheader);
  const envelope=mobileEnvelope(html);
  return {
    subject: render(revision.emailSubject), preheader,
    html: mobileDocument(`<div aria-hidden="true" style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div>${envelope.body}`,envelope.style),
    text: replaceTextLinks(render(revision.emailText,false,true),'email'), sms: replaceTextLinks(render(revision.smsBody),'sms'),
  };
}
