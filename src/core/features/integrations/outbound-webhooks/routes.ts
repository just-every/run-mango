import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { activityStatement } from '@/core/features/auth/activity-record';
import type { AuthVariables } from '@/core/features/auth/routes';
import type { Platform } from '@/core/shared/platform';
import { ulid } from '@/core/shared/ids';
import { seal } from '@/core/features/store/stripe/secrets';
import { publicWebhookHost, webhookDestination } from './destination';
import { webhookEventTypes, type WebhookDelivery, type WebhookSubscription } from './events';

const path = '/settings/outbound-webhooks';
const input = z.object({
  url: z.string().trim().min(1).max(2048),
  events: z.array(z.enum(webhookEventTypes)).min(1).max(webhookEventTypes.length).transform(events => [...new Set(events)]),
}).strict();
const subscriptionId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
const deliveryPage = z.object({before: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()}).strict();

export function outboundWebhookRoutes(platform: Platform) {
  const db = platform.database.$client;
  const routes = new Hono<{Variables: AuthVariables}>();
  routes.use(path + '/*', async (context, next) => {
    context.header('Cache-Control', 'no-store');
    if (context.get('operator').role !== 'owner') return context.json({error: 'owner_required'}, 403);
    await next();
  });
  routes.onError((_error, context) => context.json({error: 'webhooks_unavailable'}, 503));

  routes.get(path, async context => {
    const {results} = await db.prepare(`SELECT id,url,events_json AS eventsJson,disabled_at AS disabledAt
      FROM outbound_webhook_subscriptions ORDER BY disabled_at IS NOT NULL,created_at DESC,id DESC`)
      .all<Omit<WebhookSubscription, 'events'> & {eventsJson: string}>();
    return context.json({subscriptions: results.map(({eventsJson, ...row}) => ({...row, events: JSON.parse(eventsJson)}))});
  });

  routes.post(path, bodyLimit({maxSize: 4096, onError: context => context.json({error: 'request_too_large'}, 413)}), async context => {
    const parsed = input.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) return context.json({error: 'invalid_subscription'}, 400);
    const endpoint = webhookDestination(parsed.data.url);
    if (!endpoint || endpoint.origin === platform.config.publicBaseUrl.origin) return context.json({error: 'invalid_webhook_url'}, 400);
    try {
      if (!await publicWebhookHost(endpoint.hostname)) return context.json({error: 'invalid_webhook_url'}, 400);
    } catch {
      return context.json({error: 'webhook_dns_unavailable'}, 503);
    }
    const url = endpoint.href, {events} = parsed.data;
    const id = ulid(), now = Date.now(), actorId = context.get('operator').id;
    const signingSecret = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
    const encrypted = await seal(signingSecret, platform.config.sessionSigningKey);
    try {
      await db.batch([
        db.prepare('INSERT INTO outbound_webhook_subscriptions(id,url,events_json,secret_cipher,created_at) VALUES(?,?,?,?,?)')
          .bind(id, url, JSON.stringify(events), encrypted, now),
        activityStatement(db, {key: 'webhook-created:' + id, action: 'integration.webhook-created', entityType: 'outbound-webhook', entityId: id, actorId, at: now}),
      ]);
    } catch (error) {
      if (await db.prepare('SELECT id FROM outbound_webhook_subscriptions WHERE url=? AND disabled_at IS NULL').bind(url).first()) {
        return context.json({error: 'webhook_already_subscribed'}, 409);
      }
      throw error;
    }
    return context.json({subscription: {id, url, events, disabledAt: null}, signingSecret}, 201);
  });

  routes.get(path + '/:id/deliveries', async context => {
    const id = subscriptionId.safeParse(context.req.param('id'));
    const page = deliveryPage.safeParse(context.req.query());
    if (!id.success || !page.success) return context.json({error: 'invalid_request'}, 400);
    if (!await db.prepare('SELECT id FROM outbound_webhook_subscriptions WHERE id=?').bind(id.data).first()) return context.notFound();
    const limit = 20;
    const {results} = await db.prepare(`SELECT d.id,d.event_id AS eventId,e.type,e.occurred_at AS occurredAt,d.state,
      d.next_at AS nextAt,d.expires_at AS expiresAt,(
        SELECT json_group_array(json_object('number',number,'startedAt',started_at,'httpStatus',http_status,'outcome',outcome) ORDER BY number)
        FROM outbound_webhook_attempts WHERE delivery_id=d.id
      ) AS attemptsJson
      FROM outbound_webhook_deliveries d JOIN outbound_webhook_events e ON e.id=d.event_id
      WHERE d.subscription_id=? AND d.id<? ORDER BY d.id DESC LIMIT ?`)
      .bind(id.data, page.data.before ?? Number.MAX_SAFE_INTEGER, limit + 1)
      .all<Omit<WebhookDelivery, 'attempts'> & {attemptsJson: string}>();
    const deliveries = results.slice(0, limit).map(({attemptsJson, ...row}) => ({...row, attempts: JSON.parse(attemptsJson)}));
    return context.json({deliveries, nextBefore: results.length > limit ? deliveries.at(-1)?.id : null});
  });

  routes.delete(path + '/:id', async context => {
    const id = subscriptionId.safeParse(context.req.param('id'));
    if (!id.success) return context.json({error: 'invalid_request'}, 400);
    if (!await db.prepare('SELECT id FROM outbound_webhook_subscriptions WHERE id=?').bind(id.data).first()) return context.notFound();
    const now = Date.now();
    await db.batch([
      db.prepare('UPDATE outbound_webhook_subscriptions SET disabled_at=COALESCE(disabled_at,?),secret_cipher=NULL WHERE id=?').bind(now, id.data),
      db.prepare("UPDATE outbound_webhook_deliveries SET state='disabled' WHERE subscription_id=? AND state='pending'").bind(id.data),
      activityStatement(db, {key: 'webhook-disabled:' + id.data, action: 'integration.webhook-disabled', entityType: 'outbound-webhook',
        entityId: id.data, actorId: context.get('operator').id, at: now}),
    ]);
    return context.json({disabled: true});
  });
  return routes;
}
