import { z } from 'zod';
import { escapeHtml, safeEmailUrl } from './email-html-policy';
import { parseEmailHtml, type EmailNode } from './email-html-parse';

export const sponsorshipBookingSchema = z.object({
  revisionId: z.string().min(1).max(200),
  sponsorName: z.string().trim().min(1).max(160).refine(
    value => !/[\p{Cc}{}]/u.test(value), 'Use plain text for the sponsor name.',
  ),
  destinationUrl: z.string().trim().max(2000).refine(safeEmailUrl, 'Enter a valid HTTPS sponsor link.'),
}).strict();

export type SponsorshipBooking = z.infer<typeof sponsorshipBookingSchema>;

const sponsorMarker = (id: string) => `Mango sponsorship ${id}`;

export function sponsorBlock(id: string, booking: SponsorshipBooking) {
  const name = escapeHtml(booking.sponsorName);
  return `<div><p><strong>Sponsored by ${name}</strong></p><p><a title="${sponsorMarker(id)}" href="${escapeHtml(booking.destinationUrl)}">Visit ${name}</a></p></div>`;
}

function emailAnchors(nodes: EmailNode[]): ReadonlyMap<string, string>[] {
  return nodes.flatMap(node => node.kind !== 'element' ? []
    : node.html && node.tag === 'a' ? [node.attributes] : emailAnchors(node.children));
}

/** The newsletter tracker groups links with identical hrefs in the same email.
 * Only a single anchor at the booked destination can establish sponsor clicks. */
export function sponsorLink(html: string, bookingId: string) {
  const anchors = emailAnchors(parseEmailHtml(html).nodes);
  const marked = anchors.filter(anchor => anchor.get('title') === sponsorMarker(bookingId));
  if (marked.length === 0) return { kind: 'missing' as const };
  const destination = marked[0].get('href');
  if (marked.length !== 1 || !destination || !safeEmailUrl(destination)
    || anchors.filter(anchor => anchor.get('href') === destination).length !== 1) {
    return { kind: 'ambiguous' as const };
  }
  return { kind: 'link' as const, destination };
}

// A stale editor opened before booking may still submit the pre-booking body.
export function preservesSponsorLink(previous: string, next: string, bookingId: string) {
  const current = sponsorLink(next, bookingId);
  return current.kind === 'link' || (
    current.kind === 'missing' && sponsorLink(previous, bookingId).kind === 'missing'
  );
}
