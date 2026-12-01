import { Hono } from 'hono';
import { z } from 'zod';
import { hmacSha256, timingSafeEqual } from '@/core/platform/crypto';
import { readPartnerReport } from '@/core/platform/partner-report-transport';
import type { Platform } from '@/core/shared/platform';
import { sha256 } from '@/core/shared/ids';
import { newsletterPartners, partnerOrigin, partnerPairing, partnerPairingFingerprint, partnerPairingInUse, referringPartner } from '@/core/features/audience/newsletter-partners';
import { referralReference } from '@/core/features/audience/newsletter-referral';
import { reserveSignupAllowance, signupNetwork } from '@/core/features/audience/signup-security';
import { growthPeriod } from './growth-period';

const reportPath = '/partner-recommendations/report';
const reportBody = z.object({confirmed: z.number().int().safe().nonnegative()}).strict();
export type PartnerGrowth = {name: string; origin: string; gainedHere: number; gainedByPartner: number | null; disconnected: boolean};

function reportProof(pairing: string, reference: string, from: string, to: string) {
  return hmacSha256(pairing, `mango-recommendation-report-v1\0${reference}\0${from}\0${to}`);
}

export function partnerGrowthRoutes(platform: Platform) {
  const routes = new Hono();
  const db = platform.database.$client;
  routes.get(reportPath, async context => {
    context.header('Cache-Control','no-store');
    const network = signupNetwork(context.req.header('CF-Connecting-IP') ?? '') ?? 'unavailable';
    const key = await sha256(`${platform.config.contactHashSalt}:partner-report:${network}`);
    if (!await reserveSignupAllowance(db,`partner-report:${key}`,'minute',60)) {
      context.header('Retry-After','60');
      return context.json({error:'rate_limited'},429);
    }
    const period = growthPeriod(context.req.query());
    const reference = referralReference.safeParse(context.req.header('X-Mango-Recommendation'));
    const proof = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(context.req.header('Authorization') ?? '')?.[1];
    if (!period || !context.req.query('from') || !context.req.query('to')) return context.json({error:'invalid_growth_period'},400);
    if (!reference.success || !proof) return context.json({error:'invalid_partner_proof'},401);
    const partner = await referringPartner(db,reference.data);
    if (!partner) return context.json({error:'invalid_partner_proof'},401);
    const pairing = await partnerPairing(platform,partner);
    if (!timingSafeEqual(proof,await reportProof(pairing,reference.data,period.from,period.to))) {
      return context.json({error:'invalid_partner_proof'},401);
    }
    // Installations upgraded from the initial pairing schema have no fingerprint.
    // An old code shared with another partner must be rotated before it can authorize a report.
    if (partner.pairing_fingerprint === null && await partnerPairingInUse(platform,partner.origin,pairing,await partnerPairingFingerprint(platform,pairing))) {
      return context.json({error:'invalid_partner_proof'},401);
    }
    const result = await db.prepare(`SELECT coalesce(sum(g.confirmed),0) confirmed FROM newsletter_partners p
      LEFT JOIN newsletter_partner_growth g ON g.partner_id=p.id AND g.day BETWEEN ? AND ?
      WHERE p.id=? AND p.incoming_reference=? AND p.pairing_cipher=? AND p.disconnected_at IS NULL GROUP BY p.id`)
      .bind(period.from,period.to,partner.id,reference.data,partner.pairing_cipher).first<{confirmed:number}>();
    if (!result) return context.json({error:'invalid_partner_proof'},401);
    return context.json(result);
  });
  return routes;
}

export async function partnerGrowth(platform: Platform, from: string, to: string): Promise<PartnerGrowth[]> {
  const db = platform.database.$client;
  const [partners, local] = await Promise.all([
    newsletterPartners(db),
    db.prepare(`SELECT partner_id,sum(confirmed) confirmed FROM newsletter_partner_growth
      WHERE day BETWEEN ? AND ? GROUP BY partner_id`).bind(from,to).all<{partner_id:string;confirmed:number}>(),
  ]);
  const totals = new Map(local.results.map(row => [row.partner_id,row.confirmed]));
  return Promise.all(partners.map(async partner => {
    const row = {name:partner.name,origin:partner.origin,gainedHere:totals.get(partner.id) ?? 0,
      gainedByPartner:null,disconnected:partner.disconnected_at !== null};
    if (row.disconnected) return row;
    try {
      const origin = partnerOrigin(partner.origin,platform.config.local === true);
      const url = new URL(reportPath,origin);
      url.search = new URLSearchParams({from,to}).toString();
      const proof = await reportProof(await partnerPairing(platform,partner),partner.outgoing_reference,from,to);
      const result = reportBody.parse(await readPartnerReport(url,{
        Accept:'application/json', Authorization:`Bearer ${proof}`, 'X-Mango-Recommendation':partner.outgoing_reference,
      }));
      return {...row,gainedByPartner:result.confirmed};
    } catch {
      // A refused or unavailable partner report remains unknown in Insights.
      return row;
    }
  }));
}
