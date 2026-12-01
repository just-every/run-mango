import type {BrandKit} from '../settings/brand-kit';
import {htmlToText} from './authoring-content';
import {contrastRatio} from './email-contrast';
import {escapeHtml} from './email-html-policy';

const jobs = [
  ['newsletter', 'Newsletter', 'Your latest news', 'Share the news, ideas and stories your readers subscribed to receive.'],
  ['promotion', 'Promotion', 'An offer for your readers', 'Describe the offer, its terms and when it ends.'],
  ['launch', 'Product launch', 'Meet your next favourite', 'Introduce the product and explain what makes it useful.'],
  ['welcome', 'Welcome', 'Welcome aboard', 'Thank your reader for joining and explain what to expect.'],
  ['cart', 'Abandoned cart', 'Something caught your eye', 'Help your reader return to their cart. Add their products before use.'],
  ['browse', 'Browse abandonment', 'Take another look', 'Invite your reader to explore the products they viewed.'],
  ['thanks', 'Post-purchase thank-you', 'Thanks for your order', 'Thank your customer and share useful care or getting-started advice.'],
  ['review', 'Review request', 'How did we do?', 'Invite your customer to share an honest review.'],
  ['winback', 'Win-back', 'It has been a while', 'Share a useful reason to reconnect with your brand.'],
  ['event', 'Event invitation', 'You are invited', 'Add the event details, time zone and how to take part.'],
  ['permission', 'Re-permission', 'Would you like to keep hearing from us?', 'Ask already eligible readers to choose their future preferences.'],
] as const;

/** Editorial starting content, never customer facts or an activated automation. */
export const starterTemplates = jobs.map(([id, name, subject, paragraph]) => ({
  id: `starter-${id}`, name, paragraph, kind: 'starter' as const,
  composition: { name, emailSubject: subject, preheader: subject, emailBody: `<h1>${subject}</h1><p>${paragraph}</p>` },
}));

export function starterComposition(starter: (typeof starterTemplates)[number], kit: BrandKit | null): typeof starter.composition & {emailText?: string} {
  if (!kit) return starter.composition;
  const {paragraph, composition:{emailSubject:subject}} = starter;
  const logo = kit.logo ? `<p><img src="${escapeHtml(kit.logo)}" alt="Brand logo" width="${kit.logoWidth}" height="${kit.logoHeight}" style="max-width:100%;height:auto"></p>` : '';
  const buttonTextColor = contrastRatio('#000000',kit.primaryColor) >= 4.5 ? '#000000' : '#ffffff';
  const button = kit.website
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:12px;background-color:${kit.primaryColor};border-radius:${kit.buttonStyle === 'rounded' ? '8px' : '0'};color:${buttonTextColor};font-family:${kit.bodyFont}"><a href="${escapeHtml(kit.website)}" style="color:${buttonTextColor}">Visit our website</a></td></tr></table>`
    : '';
  const footer = kit.footer ? `<p>${escapeHtml(kit.footer).replace(/\r?\n/g,'<br>')}</p>` : '';
  const social = kit.socialLinks.map(link =>
    `<a href="${escapeHtml(link.url)}" style="color:${kit.linkColor}">${escapeHtml(link.label)}</a>`).join(' · ');
  const body = `${logo}<h1 style="font-family:${kit.headingFont}">${escapeHtml(subject)}</h1><p>${escapeHtml(paragraph)}</p>${button}${footer}${social ? `<p>${social}</p>` : ''}`;
  const emailBody = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:16px;background-color:#ffffff;color:#000000;border-top:6px solid ${kit.primaryColor};border-bottom:6px solid ${kit.secondaryColor};font-family:${kit.bodyFont}">${body}</td></tr></table>`;
  return {...starter.composition, emailBody, emailText:htmlToText(emailBody)};
}
