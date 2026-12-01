import type { Context } from 'hono';
import type { Platform } from '@/core/shared/platform';
import { sha256 } from '@/core/shared/ids';
import { z } from 'zod';
import { reserveSignupAllowance, signupNetwork } from '../signup-security';
import { landingDownloadKey, landingDownloadPath } from './model';
import { authorizedLandingDownload } from './repository';

const tokenSchema = z.string().min(16).max(2048).regex(/^[A-Za-z0-9_.-]+$/);

export async function landingReadAllowed(context: Context, platform: Platform) {
  const network = signupNetwork(context.req.header('CF-Connecting-IP') ?? '');
  if (!network) return platform.config.local === true;
  const key = await sha256(`${platform.config.contactHashSalt}:signup:landing-read:${network}`);
  return Boolean(await reserveSignupAllowance(platform.database.$client,`signup-landing-read:${key}`,'minute',60));
}

async function downloadGrant(platform: Platform, token: string, slug?: string) {
  if (!tokenSchema.safeParse(token).success) return null;
  const now = new Date();
  const verified = await platform.publicTokens.verify(token,'consent-confirmation',now).catch(() => null);
  if (!verified) return null;
  return authorizedLandingDownload(platform.database.$client,verified.id,await platform.publicTokens.digest(token),now.getTime(),slug);
}

export async function confirmedLandingDownloadLink(platform: Platform, token: string) {
  const grant = await downloadGrant(platform,token);
  return grant ? { href: landingDownloadPath(grant.slug,token), label: 'Download your PDF' } : undefined;
}

export async function downloadLandingFile(platform: Platform, slug: string, token: string, head: boolean) {
  const grant = await downloadGrant(platform,token,slug);
  if (!grant) return null;
  const key = landingDownloadKey(grant.id);
  const object = head ? await platform.blobs.head(key) : await platform.blobs.get(key);
  if (!object) return null;
  return new Response(head ? null : (object as R2ObjectBody).body, {headers: {
    'Cache-Control': 'no-store',
    'Content-Type': 'application/pdf',
    'Content-Length': String(object.size),
    'Content-Disposition': `attachment; filename="${grant.slug}.pdf"`,
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  }});
}
