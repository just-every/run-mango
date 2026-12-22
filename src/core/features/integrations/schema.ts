import { z } from 'zod';

export const integrationScopes = ['contacts:read', 'contacts:write', 'events:read', 'events:write', 'campaigns:send', 'clicks:read'] as const;
export type IntegrationScope = typeof integrationScopes[number];
const text = z.string().trim().min(1).max(2000);
export const credentialInput = z.object({
  name: z.string().trim().min(1).max(160),
  scopes: z.array(z.enum(integrationScopes)).min(1).max(integrationScopes.length).transform(values => [...new Set(values)]),
}).strict();
export const consentInput = z.object({
  source: text, evidence: text, brandOrLegalSender: text, messageCategory: text,
  frequencyDisclosure: text, destinationJurisdiction: text, consentVersion: text,
  occurredAt: z.iso.datetime({ offset: true }),
}).strict();
const tags = z.array(z.string().trim().min(1).max(100)).max(50).transform(values => [...new Set(values)].sort());
export const contactInput = z.object({
  email: z.string().trim().toLowerCase().email().max(320),
  displayName: z.string().trim().min(1).max(200).optional(),
  fields: z.record(z.string().min(1).max(100), z.union([z.string().max(2000), z.number().finite(), z.boolean(), z.array(z.string().max(160)).max(100), z.null()])).refine(value => Object.keys(value).length <= 50).optional(),
  /** tags replaces the whole set. addTags and removeTags leave every other tag alone. */
  tags: tags.optional(),
  addTags: tags.optional(),
  removeTags: tags.optional(),
  segmentId: z.string().min(1).max(160).optional(),
  segmentName: z.string().trim().min(1).max(160).optional(),
  subscribe: z.boolean().optional(),
  consent: consentInput.optional(),
}).strict().refine(value => Boolean(value.segmentId) !== Boolean(value.segmentName)
    || !value.segmentId && !value.segmentName && !value.subscribe && changesTags(value), 'Supply segmentId or segmentName.')
  .refine(value => !(value.tags && changesTags(value)), 'Replace tags or change some of them, not both.')
  .refine(value => !value.addTags?.some(tag => value.removeTags?.includes(tag)), 'A tag cannot be added and removed together.')
  .refine(value => !value.subscribe || Boolean(value.consent), 'Subscription requires consent evidence.');
const changesTags = (value: {addTags?: string[]; removeTags?: string[]}) => Boolean(value.addTags?.length || value.removeTags?.length);
export type ContactInput = z.infer<typeof contactInput>;
export const suppressionInput = z.object({
  email: z.string().trim().toLowerCase().email().max(320), reason: z.string().trim().min(1).max(160),
  idempotencyKey: z.string().min(8).max(200), occurredAt: z.iso.datetime({ offset: true }).optional(),
}).strict();
export const sendInput = z.object({revisionId: z.string().min(1).max(160), segmentId: z.string().min(1).max(160)}).strict();
export const pageInput = z.object({cursor: z.string().regex(/^\d{1,15}$/).default('0'), limit: z.coerce.number().int().min(1).max(100).default(50)});

export const clicksInput = z.object({cursor: z.string().max(160).default(''), limit: z.coerce.number().int().min(1).max(100).default(50)}).strict();

export class IntegrationError extends Error {
  constructor(readonly code: string, readonly status: 400 | 401 | 403 | 404 | 409 | 429 | 503) { super(code); }
}
