import { Hono } from 'hono';
import type { AuthVariables } from '@/core/features/auth/routes';
import { landingBlocker, landingImageExists, publishLanding, unpublishLanding } from './publication';
import { readCapped } from '@/core/api/read-capped';
import { ulid } from '@/core/shared/ids';
import type { Platform } from '@/core/shared/platform';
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
    pages: (await listLandingPages(db,platform.agentInstallation)).map(page => ({
      slug: page.slug, title: page.title, template: page.template,
      url: new URL(landingPath(page.slug), platform.config.local ? context.req.url : platform.config.publicBaseUrl).href,
      published: page.unpublishedAt === null, ...(page.unpublishedAt === null && !page.visible ? {held:true} : {}),
    })),
  }));

  routes.post('/audience/landing-pages', async context => {
    const sender = landingBlocker(platform, false);
    if (sender) return context.json(sender, 409);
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
    const blocker = landingBlocker(platform, input.challengeEnabled === 'true');
    if (blocker) return context.json(blocker, 409);
    if (relaySubscribeSiteKey(platform) && (download !== undefined || input.template === 'lead-magnet')) {
      return context.json({ error: 'downloads_unavailable', detail: 'Confirmation PDF downloads are unavailable while managed relay confirmations are active.' }, 409);
    }
    if (!download && input.template === 'lead-magnet') {
      return context.json({ error: 'download_required', detail: 'Attach the PDF that subscribers will receive.' }, 400);
    }
    if (!await landingImageExists(platform, input.imageSha256)) {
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

    const created = await publishLanding(db, input, {
      now, id, actor: {type:'operator', id:operator.id}, download:Boolean(download),
    });
    if (!created) {
      if (download) await platform.blobs.delete(key);
      return context.json({ error: 'slug_unavailable', detail: 'That page slug has already been used.' }, 409);
    }
    return context.json({ slug: input.slug }, 201);
  });

  routes.delete('/audience/landing-pages/:slug', async context => {
    const slug = landingSlug.safeParse(context.req.param('slug'));
    if (!slug.success) return context.json({ error: 'invalid_slug' }, 400);
    const updated = await unpublishLanding(db, slug.data, {type:'operator', id:context.get('operator').id});
    return updated ? context.json({ unpublished: true }) : context.json({ error: 'not_found' }, 404);
  });
  return routes;
}
