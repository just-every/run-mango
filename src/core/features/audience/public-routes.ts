import { Hono } from 'hono';
import { z } from 'zod';

import { publicFormLimit, readParams } from '@/core/api/input';
import { productConfig } from '@/ext/config';

import { invalidLink, messagePage } from './message-response';
import type { createAudienceService } from './service';
import { registerPreferenceRoutes } from './preference-routes';
import type { Platform } from '@/core/shared/platform';
import { confirmedLandingDownloadLink } from './landing-pages/public';
import { registerUnsubscribeRoutes } from './unsubscribe-routes';
import { signupGuideContentType, signupGuideKey } from './signup-guides';

const tokenParams = z.object({ token: z.string().min(16) });
const confirmation = z.object({ confirm: z.union([z.literal(true), z.literal('true')]) });

function safeToken(value: string) {
  return encodeURIComponent(value);
}

const alreadyUsed = { title: 'Link already used', heading: 'This confirmation link has already been used' };
const guideLink = (token: string) => [{ href: `/consent/download/${safeToken(token)}`, label: 'Download your guide' }];

export function createAudiencePublicRoutes(service: ReturnType<typeof createAudienceService>, database?:D1Database, platform?: Platform) {
  const routes = new Hono();
  routes.use('*',async(context,next)=>{context.header('Cache-Control','no-store');context.header('Referrer-Policy','no-referrer');await next();});

  registerUnsubscribeRoutes(routes, service, database);
  registerPreferenceRoutes(routes, service.preferences);

  routes.get('/consent/confirm/:token', async (context) => {
    const params = readParams(context, tokenParams);
    if ('error' in params) return invalidLink(context);
    const result = await service.previewConsentConfirmation(params.data.token);
    if (result.kind === 'already-confirmed') {
      const download = await service.confirmedSignupGuide(params.data.token);
      return messagePage(context, 410, { ...alreadyUsed, links: download.kind === 'available' ? guideLink(params.data.token) : undefined });
    }
    if (result.kind !== 'confirmation-required') return invalidLink(context);
    return messagePage(context, 200, {
      title: 'Confirm subscription', heading: 'Confirm subscription', text: productConfig.readerSignup?.confirmationText ?? 'Confirm that you want to receive this newsletter.', mark: 'stamp',
      readerSignup: true,
      form: { action: `/consent/confirm/${safeToken(params.data.token)}`, button: 'Confirm subscription' },
    });
  });

  routes.post('/consent/confirm/:token', publicFormLimit(), async (context) => {
    const params = readParams(context, tokenParams);
    if ('error' in params) return invalidLink(context);
    const body = (context.req.header('Content-Type') ?? '').includes('application/json')
      ? await context.req.json().catch(() => undefined)
      : await context.req.parseBody().catch(() => undefined);
    if (!confirmation.safeParse(body).success) return context.json({ error: 'invalid_request' }, 400);
    const result = await service.confirmConsent(params.data.token, new Date(), context.req.header('CF-Connecting-IP'), new URL(context.req.url));
    if (result.kind === 'already-confirmed') {
      const download = await service.confirmedSignupGuide(params.data.token);
      return messagePage(context, 410, { ...alreadyUsed, text: 'It cannot change your current subscription status.',
        links: download.kind === 'available' ? guideLink(params.data.token) : undefined });
    }
    if (result.kind === 'confirmed') {
      const download = platform ? await confirmedLandingDownloadLink(platform,params.data.token) : undefined;
      const guide = await service.confirmedSignupGuide(params.data.token);
      const links = download ? [download] : guide.kind === 'available' ? guideLink(params.data.token) : undefined;
      return messagePage(context, 200, {
        title: 'Subscription confirmed', heading: 'Subscription confirmed', text: 'Your consent has been recorded.', mark: 'posted', readerSignup: !links,
        links,
        shareLink: result.referralLink ? { label: 'Your referral link', url: result.referralLink } : undefined,
      });
    }
    return invalidLink(context);
  });

  routes.get('/consent/download/:token', async context => {
    const params = readParams(context, tokenParams);
    if ('error' in params || !platform) return invalidLink(context);
    const download = await service.confirmedSignupGuide(params.data.token);
    if (download.kind !== 'available') return invalidLink(context);
    if (!await service.takeSignupGuideAllowance(download.digest)) {
      return messagePage(context, 429, {title: 'Too many downloads', heading: 'Please wait before trying again'});
    }
    const file = await platform.blobs.get(signupGuideKey(download.guide.id));
    if (!file || !('body' in file)) return invalidLink(context);
    context.header('Content-Type', signupGuideContentType);
    context.header('Content-Disposition', `attachment; filename="${download.guide.filename}"`);
    context.header('X-Content-Type-Options', 'nosniff');
    return context.body(file.body);
  });

  return routes;
}
