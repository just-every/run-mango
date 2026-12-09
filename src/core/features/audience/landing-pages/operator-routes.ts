import { Hono } from 'hono';
import type { AuthVariables } from '@/core/features/auth/routes';
import { campaignAssetKey } from '@/core/features/campaign-assets/limits';
import { findCampaignAsset } from '@/core/features/campaign-assets/repository';
import { readCapped } from '@/core/api/read-capped';
import { ulid } from '@/core/shared/ids';
import type { Platform } from '@/core/shared/platform';
import { postalAddressWait, senderIdentitySchema, senderProfileSchema } from '@/core/features/settings/sender-validation';
import { relaySubscribeSiteKey } from '../signup-security';
import { landingDownloadKey, landingDownloadMaxBytes, landingInput, landingPath, landingSlug } from './model';
import { listLandingPages } from './repository';

const payloadLimit = landingDownloadMaxBytes + 16_384;
const downloadType = 'application/pdf';

export function landingOperatorRoutes(platform: Platform) {
  const db = platform.database.$client;
  const routes = new Hono<{ Variables: AuthVariables }>();
  routes.get('/audience/landing-pages', async context => context.json({
    downloadsAvailable: !relaySubscribeSiteKey(platform),
    pages: (await listLandingPages(db)).map(page => ({
      slug: page.slug, title: page.title, template: page.template,
      url: new URL(landingPath(page.slug), platform.config.local ? context.req.url : platform.config.publicBaseUrl).href,
      published: page.unpublishedAt === null,
    })),
  }));

  routes.post('/audience/landing-pages', async context => {
    if (!senderIdentitySchema.safeParse(platform.config.mailSender).success) {
      return context.json({ error: 'sender_not_configured', detail: senderProfileSchema.safeParse(platform.config.mailSender).success ? postalAddressWait.replace('Sending waits', 'Publishing a signup page waits') : 'Complete your sender profile before publishing.' }, 409);
    }
    const request = context.req.raw;
    const contentType = request.headers.get('Content-Type') ?? '';
    if (contentType.split(';')[0].trim().toLowerCase() !== 'multipart/form-data') return context.json({ error: 'multipart_required' }, 415);
    if (Number(request.headers.get('Content-Length')) > payloadLimit) return context.json({ error: 'payload_too_large' }, 413);
    const bytes = await readCapped(request.body, payloadLimit);
    if (!bytes) return context.json({ error: 'payload_too_large' }, 413);
    const body = await new Response(bytes, { headers: { 'Content-Type': contentType } }).formData().catch(() => null);
    if (!body) return context.json({ error: 'invalid_multipart' }, 400);
    const entries = Object.fromEntries(body);
    const { download, ...values } = entries;
    const parsed = landingInput.safeParse(values);
    if (!parsed.success || [...body].length !== Object.keys(entries).length) {
      return context.json({ error: 'invalid_landing_page', detail: 'Check the page fields and use a valid URL and slug.' }, 400);
    }

    const input = parsed.data;
    const operator = context.get('operator');
    if (input.challengeEnabled === 'false' && !['owner','admin'].includes(operator.role)) {
      return context.json({ error: 'verification_authority_required', detail: 'Only Owners and Admins can turn off verification.' }, 403);
    }
    if (input.challengeEnabled === 'true' && !platform.config.signupTurnstile && !relaySubscribeSiteKey(platform)) {
      return context.json({ error: 'verification_unavailable', detail: 'Configure signup verification before publishing with verification enabled.' }, 409);
    }
    if (relaySubscribeSiteKey(platform) && (download !== undefined || input.template === 'lead-magnet')) {
      return context.json({ error: 'downloads_unavailable', detail: 'Confirmation PDF downloads are unavailable while managed relay confirmations are active.' }, 409);
    }
    if (!download && input.template === 'lead-magnet') {
      return context.json({ error: 'download_required', detail: 'Attach the PDF that subscribers will receive.' }, 400);
    }
    const asset = await findCampaignAsset(db, input.imageSha256);
    if (!asset || !await platform.blobs.head(campaignAssetKey(asset.sha256))) {
      return context.json({ error: 'image_not_found', detail: 'Upload a social-share image before publishing.' }, 400);
    }
    const now = Date.now(), id = ulid(now), key = landingDownloadKey(id);
    if (download !== undefined) {
      if (typeof download === 'string' || download.size > landingDownloadMaxBytes) {
        return context.json({ error: 'invalid_download', detail: 'Choose a PDF up to 10 MB.' }, 400);
      }
      const fileHeader = await download.slice(0,5).text();
      const fileTrailer = await download.slice(Math.max(0,download.size-1024)).text();
      if (!/^%PDF-$/.test(fileHeader) || !/%%EOF\s*$/.test(fileTrailer)) {
        return context.json({ error: 'invalid_download', detail: 'Choose a complete PDF file.' }, 400);
      }
      await platform.blobs.put(key, download, { httpMetadata: { contentType: downloadType } });
    }

    const [created] = await db.batch([
      db.prepare(`INSERT INTO signup_landing_pages
        (id,slug,template,title,description,privacy_url,image_sha256,has_download,challenge_enabled,published_at)
        VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(slug) DO NOTHING RETURNING id`)
        .bind(id,input.slug,input.template,input.title,input.description,input.privacyUrl,input.imageSha256,Number(Boolean(download)),Number(input.challengeEnabled==='true'),now),
      db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'signup-landing-page',id,'signup.landing.published','operator',?,json_object('template',template,'challengeEnabled',challenge_enabled),?,?
        FROM signup_landing_pages WHERE id=?`).bind(ulid(),`signup-landing-published:${id}`,operator.id,now,now,id),
    ]);
    if (!created.results.length) {
      if (download) await platform.blobs.delete(key);
      return context.json({ error: 'slug_unavailable', detail: 'That page slug has already been used.' }, 409);
    }
    return context.json({ slug: input.slug }, 201);
  });

  routes.delete('/audience/landing-pages/:slug', async context => {
    const slug = landingSlug.safeParse(context.req.param('slug'));
    if (!slug.success) return context.json({ error: 'invalid_slug' }, 400);
    const now = Date.now();
    const [updated] = await db.batch([
      db.prepare('UPDATE signup_landing_pages SET unpublished_at=? WHERE slug=? AND unpublished_at IS NULL RETURNING id').bind(now,slug.data),
      db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
        SELECT ?,'signup-landing-unpublished:'||id,'signup-landing-page',id,'signup.landing.unpublished','operator',?,'{}',?,?
        FROM signup_landing_pages WHERE slug=? AND unpublished_at=? ON CONFLICT(operation_key) DO NOTHING`)
        .bind(ulid(),context.get('operator').id,now,now,slug.data,now),
    ]);
    return updated.results.length ? context.json({ unpublished: true }) : context.json({ error: 'not_found' }, 404);
  });
  return routes;
}
