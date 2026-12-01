import { z } from 'zod';
import type { Platform } from '@/core/shared/platform';
import { hmacSha256 } from '@/core/platform/crypto';
import { unseal } from '@/core/features/store/stripe/secrets';
import { referralReference } from './newsletter-referral';

export const partnerSettings = z.object({
  origin: z.string().trim().url().max(300),
  name: z.string().trim().min(1).max(100),
  offered: z.boolean(),
  pairing: referralReference.optional(),
}).strict();

export function partnerOrigin(value: string, local: boolean) {
  const url = new URL(value);
  const loopback = local && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.protocol === 'http:';
  const publicHost = url.protocol === 'https:' && !url.port
    && /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/i.test(url.hostname)
    && !/\.(localhost|local|internal|test|invalid|example)$/i.test(url.hostname);
  if ((!publicHost && !loopback) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Invalid partner origin.');
  }
  return url.origin;
}

export function newsletterOrigin(platform: Platform, request: Request) {
  return platform.config.local === true ? new URL(request.url).origin : platform.config.publicBaseUrl.origin;
}

export type NewsletterPartner = {origin: string; name: string; offered: boolean; disconnected: boolean};
export type Recommendation = {name: string; url: string};
type StoredPartner = {id: string; origin: string; name: string; offered: number; pairing_cipher: string; outgoing_reference: string; disconnected_at: number | null};

export async function newsletterPartners(db: D1Database) {
  const rows = await db.prepare('SELECT id,origin,name,offered,pairing_cipher,outgoing_reference,disconnected_at FROM newsletter_partners ORDER BY name,origin').all<StoredPartner>();
  return rows.results;
}

export function referringPartner(db: D1Database, reference: string) {
  return db.prepare('SELECT id,origin,pairing_cipher,pairing_fingerprint FROM newsletter_partners WHERE incoming_reference=? AND disconnected_at IS NULL')
    .bind(reference).first<Pick<StoredPartner,'id'|'origin'|'pairing_cipher'> & {pairing_fingerprint:string | null}>();
}

export function recommendationReference(pairing: string, source: string, destination: string) {
  return hmacSha256(pairing, `mango-recommendation-v1\0${source}\0${destination}`);
}

export function partnerPairing(platform: Platform, partner: Pick<StoredPartner,'pairing_cipher'>) {
  return unseal(partner.pairing_cipher, `newsletter-partners:${platform.config.sessionSigningKey}`);
}

export function partnerPairingFingerprint(platform: Platform, pairing: string) {
  return hmacSha256(platform.config.sessionSigningKey, `mango-recommendation-pairing-v1\0${pairing}`);
}

export async function partnerPairingInUse(platform: Platform, origin: string, pairing: string, fingerprint: string) {
  const otherCodes = await platform.database.$client.prepare(`SELECT pairing_cipher,pairing_fingerprint FROM newsletter_partners
    WHERE origin<>? AND (pairing_fingerprint=? OR (pairing_fingerprint IS NULL AND disconnected_at IS NULL))`)
    .bind(origin,fingerprint).all<{pairing_cipher:string;pairing_fingerprint:string | null}>();
  for (const other of otherCodes.results) {
    if (other.pairing_fingerprint || await partnerPairing(platform, other) === pairing) return true;
  }
  return false;
}

export async function signupRecommendations(db: D1Database) {
  const partners = await db.prepare('SELECT name,origin,outgoing_reference FROM newsletter_partners WHERE offered=1 AND disconnected_at IS NULL ORDER BY name,origin')
    .all<Pick<StoredPartner,'name'|'origin'|'outgoing_reference'>>();
  return partners.results.map(partner => {
    const url = new URL('/subscribe', partner.origin);
    url.searchParams.set('recommendedBy', partner.outgoing_reference);
    return {name: partner.name, url: url.href};
  });
}
