import { z } from 'zod';
import { escapeHtml, safeEmailUrl } from './email-html-policy';
import { parseEmailHtml, type EmailNode } from './email-html-parse';
import { mobileClass } from './email-mobile';
import { htmlToText } from './authoring-content';
import { rewriteTextLinks } from './message-links';

export const sponsorNameLimit = 154;

export const sponsorshipBookingSchema = z.object({
  revisionId: z.string().min(1).max(200),
  sponsorName: z.string().trim().min(1).max(sponsorNameLimit).refine(
    value => !/[\p{Cc}{}]/u.test(value), 'Use plain text for the sponsor name.',
  ),
  destinationUrl: z.string().trim().max(2000).refine(safeEmailUrl, 'Enter a valid HTTPS sponsor link.'),
}).strict();

export type SponsorshipBooking = z.infer<typeof sponsorshipBookingSchema>;
export type BookedSponsor = { id: string; name: string };

const sponsorMarker = (id: string) => `Mango sponsorship ${id}`;

export function sponsorBlock(id: string, booking: SponsorshipBooking) {
  const name = escapeHtml(booking.sponsorName);
  return `<div><p><strong>Sponsored by ${name}</strong></p><p><a title="${sponsorMarker(id)}" href="${escapeHtml(booking.destinationUrl)}">Visit ${name}</a></p></div>`;
}

const normalized = (value: string) => value.replace(/\s+/gu, ' ').trim();
function text(nodes: EmailNode[]): string {
  return nodes.map(node => node.kind === 'text' ? node.text : node.kind === 'element' ? text(node.children) : '').join('');
}

/** The newsletter tracker groups links with identical hrefs in the same email.
 * Only a single anchor at the booked destination can establish sponsor clicks. */
export function sponsorLink(html: string, bookingId: string, sponsorName?: string): string | undefined {
  const parsed = parseEmailHtml(html);
  const hiddenClasses = new Set(parsed.mobile?.settings
    .filter(row => row.hideOnDesktop || row.hideOnMobile).map(row => mobileClass(row.block)));
  const disclosure = sponsorName === undefined ? undefined : normalized(`Sponsored by ${sponsorName}`);
  const anchors: Array<{ href?: string; marked: boolean; visible: boolean; disclosed: boolean }> = [];
  function visit(nodes: EmailNode[], disclosed: boolean, hidden: boolean) {
    const labeled = disclosed || nodes.some(node => node.kind === 'element' && node.tag === 'p' &&
      !hiddenClasses.has(node.attributes.get('class') ?? '') && normalized(text(node.children)) === disclosure);
    for (const node of nodes) {
      if (node.kind !== 'element' || !node.html) continue;
      const isHidden = hidden || hiddenClasses.has(node.attributes.get('class') ?? '');
      if (node.tag === 'a') anchors.push({
        href: node.attributes.get('href'), marked: node.attributes.get('title') === sponsorMarker(bookingId),
        visible: !isHidden, disclosed: labeled,
      });
      visit(node.children, labeled, isHidden);
    }
  }
  visit(parsed.nodes, disclosure === undefined, false);
  const marked = anchors.filter(anchor => anchor.marked);
  const destination = marked[0]?.href;
  if (marked.length !== 1 || !destination || !safeEmailUrl(destination)
    || anchors.filter(anchor => anchor.href === destination).length !== 1) return undefined;
  if (disclosure !== undefined) {
    if (!marked[0].visible || !marked[0].disclosed) return undefined;
    // The plain-text renderer tracks literal URLs as well as anchor destinations.
    const sentinel = '\u0000';
    const rewritten = rewriteTextLinks(htmlToText(html), new Map([[destination, sentinel]]));
    if (rewritten.split(sentinel).length !== 2) return undefined;
  }
  return destination;
}
