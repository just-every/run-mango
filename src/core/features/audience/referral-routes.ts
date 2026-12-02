import { Hono } from 'hono';
import { z } from 'zod';
import seed from '../../../../seed.json' with {type: 'json'};
import { readCapped } from '@/core/api/read-capped';
import type { AuthVariables } from '@/core/features/auth/routes';
import type { Platform } from '@/core/shared/platform';
import { ulid } from '@/core/shared/ids';
import { createReferralRewards, referralRewardFileKey, referralRewardFilePurpose } from './referral-rewards';
import { reserveSignupAllowance } from './signup-security';

const maxFileBytes = seed.limits.maxReferralRewardFileBytes;
const maxRequestBytes = maxFileBytes + 16_384;
const rewardTypes = seed.limits.allowedReferralRewardFileContentTypes;
const maxDownloadsPerMinute = seed.limits.referralRewardDownloadsPerMinute;
const fields = {
  threshold: z.coerce.number().int().min(1).max(10_000),
  title: z.string().trim().min(1).max(100),
};
const milestone = z.discriminatedUnion('kind', [
  z.object({...fields, kind: z.literal('code'), reward: z.string().trim().min(1).max(200)}),
  z.object({...fields, kind: z.literal('manual'), reward: z.string().trim().min(1).max(1000)}),
  z.object({...fields, kind: z.literal('file'), file: z.file().min(1).max(maxFileBytes).mime([...rewardTypes])}),
]);
const entityId = z.string().min(1).max(128).regex(/^[a-zA-Z0-9_-]+$/);
const pageSize = 50;
const pageNumber = z.coerce.number().int().min(1).max(Math.floor(Number.MAX_SAFE_INTEGER / pageSize));

async function readMilestone(request: Request) {
  if (Number(request.headers.get('Content-Length') ?? 0) > maxRequestBytes) return;
  const bytes = await readCapped(request.body, maxRequestBytes);
  if (!bytes) return;
  const contentType = request.headers.get('Content-Type') ?? '';
  if (contentType.startsWith('multipart/form-data')) {
    const body = new Response(bytes, {headers: {'Content-Type': contentType}});
    const form = await body.formData().catch(() => undefined);
    return form && Object.fromEntries(form);
  }
  const body = new Response(bytes);
  return body.json().catch(() => undefined);
}

async function rewardFileMatches(file: File) {
  if (file.type === 'application/pdf') return (await file.slice(0, 5).text()) === '%PDF-';
  try {
    const text = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
    return !text.includes('\0');
  } catch { return false; }
}

export function referralOperatorRoutes(platform: Platform) {
  const routes = new Hono<{ Variables: AuthVariables }>();
  const db = platform.database.$client;
  routes.use('/audience/referrals/*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    await next();
  });

  routes.get('/audience/referrals', async context => {
    const page = pageNumber.safeParse(context.req.query('page') ?? '1');
    if (!page.success) return context.json({error: 'invalid_page'}, 400);
    const [milestones, awards] = await Promise.all([
      db.prepare(`SELECT id, threshold, title, kind FROM subscriber_referral_milestones ORDER BY threshold`).all(),
      db.prepare(`SELECT w.id, m.title, m.kind, c.display_name AS reader, c.email, w.state, CASE WHEN m.kind = 'manual' THEN m.reward END AS instructions,
        w.awarded_at AS awardedAt, w.fulfilled_at AS fulfilledAt
        FROM subscriber_referral_awards w JOIN subscriber_referral_milestones m ON m.id = w.milestone_id
        JOIN contacts c ON c.id = w.referrer_id ORDER BY w.awarded_at DESC, w.id DESC LIMIT ? OFFSET ?`)
        .bind(pageSize + 1, (page.data - 1) * pageSize).all(),
    ]);
    return context.json({milestones: milestones.results, awards: awards.results.slice(0, pageSize), more: awards.results.length > pageSize});
  });

  routes.post('/audience/referrals/milestones', async context => {
    const input = milestone.safeParse(await readMilestone(context.req.raw));
    if (!input.success) return context.json({error: 'invalid_referral_milestone', detail: 'Enter a referral count and title, and provide a code, PDF or plain-text file, or gift instructions.'}, 400);
    const reward = input.data;
    const id = ulid();
    const key = referralRewardFileKey(id);
    const file = reward.kind === 'file' ? reward.file : undefined;
    if (file) {
      if (!await rewardFileMatches(file)) return context.json({error: 'invalid_reward_file', detail: 'Upload a PDF or a UTF-8 plain-text file.'}, 400);
      await platform.blobs.put(key, await file.arrayBuffer(), {httpMetadata: {contentType: file.type}});
    }
    const row = await db.prepare(`INSERT INTO subscriber_referral_milestones (id, threshold, title, kind, reward, file_type, created_by, created_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(threshold) DO NOTHING RETURNING id`)
      .bind(id, reward.threshold, reward.title, reward.kind, reward.kind === 'file' ? '' : reward.reward,
        file?.type ?? null, context.get('operator').id, Date.now()).first();
    if (!row) {
      if (file) await platform.blobs.delete(key);
      return context.json({error: 'milestone_exists', detail: 'A reward already uses that referral count.'}, 409);
    }
    return context.json({id}, 201);
  });

  routes.post('/audience/referrals/awards/:id/fulfill', async context => {
    const id = entityId.safeParse(context.req.param('id'));
    if (!id.success) return context.json({error: 'invalid_award'}, 400);
    const entry = await db.prepare(`UPDATE subscriber_referral_awards
      SET fulfilled_at = COALESCE(fulfilled_at, ?), fulfilled_by = COALESCE(fulfilled_by, ?)
      WHERE id = ? AND milestone_id IN (SELECT id FROM subscriber_referral_milestones WHERE kind = 'manual')
      RETURNING fulfilled_at AS fulfilledAt`).bind(Date.now(), context.get('operator').id, id.data).first();
    return entry ? context.json(entry) : context.json({error: 'manual_award_not_found'}, 404);
  });

  routes.post('/audience/referrals/links/:id', async context => {
    const id = entityId.safeParse(context.req.param('id'));
    if (!id.success) return context.json({error: 'invalid_contact'}, 400);
    const url = await createReferralRewards(platform).link(id.data, new URL(context.req.url));
    return url ? context.json({url}) : context.json({error: 'confirmed_subscriber_required'}, 404);
  });
  return routes;
}

export function referralDownloadRoutes(platform: Platform) {
  const routes = new Hono();
  const db = platform.database.$client;
  routes.get('/consent/referral-reward/:token', async context => {
    const token = context.req.param('token');
    context.header('Cache-Control', 'no-store');
    context.header('Referrer-Policy', 'no-referrer');
    if (token.length > 512) return context.notFound();
    const claims = await platform.publicTokens.verify(token, referralRewardFilePurpose).catch(() => undefined);
    if (!claims) return context.notFound();
    const allowance = await reserveSignupAllowance(db, `referral-file:${claims.id}`, 'minute', maxDownloadsPerMinute);
    if (!allowance) return context.json({error: 'rate_limited'}, 429, {'Retry-After': '60'});
    const award = await db.prepare(`SELECT m.id, m.file_type AS fileType
      FROM subscriber_referral_awards w JOIN subscriber_referral_milestones m ON m.id = w.milestone_id
      WHERE w.id = ? AND m.kind = 'file' AND w.state IN ('sending','sent','uncertain')`).bind(claims.id)
      .first<{id: string; fileType: typeof rewardTypes[number]}>();
    if (!award) return context.notFound();
    const blob = await platform.blobs.get(referralRewardFileKey(award.id));
    if (!blob) return context.notFound();
    const extension = award.fileType === 'application/pdf' ? 'pdf' : 'txt';
    return context.body(blob.body, 200, {
      'Content-Type': award.fileType,
      'Content-Disposition': `attachment; filename="referral-reward.${extension}"`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
  });
  return routes;
}
