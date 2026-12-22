import { createServerFn } from '@tanstack/react-start';
import { setResponseHeader, setResponseStatus } from '@tanstack/react-start/server';
import { notFound } from '@tanstack/react-router';
import type { LandingSignupPage, SubscribeInfo } from '../ui/subscribe-page';

export const loadLandingSignup = createServerFn({ method: 'GET' })
  .validator((data: { slug: string }) => ({ slug: typeof data?.slug === 'string' ? data.slug : '' }))
  .handler(async ({ data }) => {
    const [{ requestApi }, { landingSlug }] = await Promise.all([
      import('@/core/app/request-platform'),
      import('./model'),
    ]);
    if (!landingSlug.safeParse(data.slug).success) throw notFound();
    const read = requestApi.getStore();
    if (!read) throw new Error('Missing public request context.');
    const response = await read(`/join/${data.slug}/info`);
    if (response.status === 404) throw notFound();
    if (response.status === 429) {
      setResponseStatus(429);
      return { kind: 'rate-limited' as const };
    }
    if (response.status === 503) {
      // document-dispatch.ts gives the page its 503.
      setResponseHeader('Retry-After', response.headers.get('Retry-After') ?? '3600');
      return { kind: 'closed' as const };
    }
    if (!response.ok) throw new Error('This signup page is temporarily unavailable.');
    const page = await response.json() as { page: LandingSignupPage; info: SubscribeInfo };
    return { kind: 'page' as const, ...page };
  });
