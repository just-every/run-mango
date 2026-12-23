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
export const messageRendererVersion = 'mango-message-v3';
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
  return [revision.emailSubject,revision.preheader,mobileEnvelope(revision.emailBody).body,revision.emailText,revision.smsBody].flatMap(invalidPersonalisation);
}
function rewriteEmailHrefs(html: string, target: (destination: string) => string | undefined) {
  return html.replace(/\bhref\s*=\s*(["'])(.*?)\1/gi, (attribute, quote: string, url: string) => {
    const replacement = target(url.replaceAll('&amp;', '&'));
    return replacement ? `href=${quote}${escapeHtml(replacement)}${quote}` : attribute;
  });
}
/** Pure rendering: no capabilities, writes, contacts or network are acquired here. */
export function renderMessageContent(revision: MessageRevision, options: {
  catalog?:CatalogRenderings; catalogDiagnostics?:boolean; analytics?:AnalyticsContext; values?: Record<string, string | null | undefined>; unsubscribeUrl: string; preferenceUrl?: string; rewrittenLinks?: ReadonlyMap<string, string>;
  catalogRewrites?: ReadonlyMap<string, string>;
}) {
  const chosen=catalogBlocks(revision.emailBody);
  if(chosen.length&&(!options.catalog||chosen.some(row=>!options.catalog![row.key])))throw new CatalogUnavailable();
  const values = options.values ?? {};
  const render = (template: string, html = false, catalogText = false) => {
    const encode = html ? escapeHtml : (value: string) => value;
    // One pass prevents contact values and fallbacks from introducing new managed tokens.
    return template.replace(/\{\{([\s\S]*?)\}\}|MANGO_CATALOG_([A-Za-z0-9+/]+={0,2})/g, (match, token: string|undefined, key:string|undefined) => {
      if(key){if(!catalogText||!decodeCatalogBlock(key))return match;const value=options.catalog?.[key];if(!value)throw new CatalogUnavailable();return rewriteTextLinks(value.text,options.catalogRewrites);}
      const parsed = parseToken(token!);
      if (!parsed) return match;
      const value = personalisationValue(values, parsed.key);
      return encode(parsed.managed === 'unsubscribe_url' ? options.unsubscribeUrl : parsed.managed === 'physical_address' ? revision.physicalAddress : value || parsed.fallback!);
    });
  };
  const catalogTokens = new Set(options.catalogRewrites?.values());
  const replaceTextLinks = (text:string,channel:'email'|'sms') => {const links=new Map(textLinkDestinations(text).map(url=>[url,analyticsUrl(url,options.analytics,channel)]));for(const [url,target] of options.rewrittenLinks??[])links.set(url,target);for(const token of catalogTokens)links.set(token,token);return rewriteTextLinks(text,links);};
  const personalHtml=render(revision.emailBody,true);
  const catalog = options.catalogRewrites && options.catalog ? Object.fromEntries(Object.entries(options.catalog).map(([key, value]) =>
    [key, {...value, html:rewriteEmailHrefs(value.html,url=>options.catalogRewrites?.get(url))}])) : options.catalog;
  const expanded = chosen.length ? insertCatalogHtml(personalHtml,catalog!,options.catalogDiagnostics) : personalHtml;
  const html = rewriteEmailHrefs(expanded, url => catalogTokens.has(url) ? undefined
    : options.rewrittenLinks?.get(url) ?? analyticsUrl(url,options.analytics,'email'));
  const preheader = render(revision.preheader);
  const envelope=mobileEnvelope(html);
  const preferenceFooter = options.preferenceUrl ? `<p><a href="${escapeHtml(options.preferenceUrl)}">Manage marketing preferences</a></p>` : '';
  const preferenceText = options.preferenceUrl ? `\n\nManage marketing preferences: ${options.preferenceUrl}` : '';
  return {
    // A reader's own words can hold a line break, which no mail subject may.
    subject: render(revision.emailSubject).replace(/\p{Cc}+/gu,' '), preheader,
    html: mobileDocument(`<div aria-hidden="true" style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div>${envelope.body}${preferenceFooter}`,envelope.style),
    text: replaceTextLinks(render(revision.emailText,false,true),'email')+preferenceText, sms: replaceTextLinks(render(revision.smsBody),'sms'),
  };
}
