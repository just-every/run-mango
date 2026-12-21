import { z } from 'zod';

export const landingTemplates = {
  'lead-magnet': { label: 'Lead magnet', action: 'Request download' },
  waitlist: { label: 'Waitlist', action: 'Join the waitlist' },
  giveaway: { label: 'Giveaway entry', action: 'Enter the giveaway' },
  event: { label: 'Event signup', action: 'Sign up for the event' },
  launch: { label: 'Product launch', action: 'Get launch updates' },
} as const;

export const landingSlug = z.string().min(1).max(70).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const landingPath = (slug: string) => `/join/${slug}`;
export const landingDownloadPath = (slug: string, token: string) => `${landingPath(slug)}/download/${encodeURIComponent(token)}`;
export const landingDownloadKey = (pageId: string) => `signup-landing-downloads/${pageId}.pdf`;
export const landingDownloadMaxBytes = 10_485_760;

export const landingInput = z.object({
  slug: landingSlug,
  template: z.enum(['lead-magnet','waitlist','giveaway','event','launch']),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(1200),
  privacyUrl: z.url({protocol: /^https?$/}).max(500).refine(value => {
    const url = new URL(value);
    return !url.username && !url.password;
  }),
  imageSha256: z.string().regex(/^[a-f0-9]{64}$/),
  challengeEnabled: z.enum(['true', 'false']).default('true'),
}).strict();

export type LandingPage = Omit<z.infer<typeof landingInput>, 'challengeEnabled'> & {
  id: string;
  hasDownload: number;
  challengeEnabled: number;
  publishedAt: number;
  unpublishedAt: number | null;
};
