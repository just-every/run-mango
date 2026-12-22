import { Hono } from 'hono';
import { z } from 'zod';
import { readJson } from '@/core/api/input';
import type { AuthVariables } from '@/core/features/auth/routes';
import { effectiveRole } from '@/core/features/auth/product-roles';
import { isIanaTimeZone } from '@/core/features/lifecycle/schedule';
import type { Platform } from '@/core/shared/platform';
import { changeNewsletterTimeZone, newsletterTimeZone } from './newsletter-time-zone';
import { senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged } from './sender-authority';

const changeSchema = z.object({
  timeZone: z.string().min(1).max(100).refine(isIanaTimeZone, 'Choose a time zone such as Europe/Dublin.'),
}).strict();
const permitted = `${senderWriteGuard} AND EXISTS(SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id
  LEFT JOIN operator_product_roles r ON r.operator_id=n.id WHERE n.id=? AND ${effectiveRole} IN ('owner','admin'))`;

export function newsletterTimeZoneRoutes(platform: Platform) {
  const routes = new Hono<{ Variables: AuthVariables }>();
  const db = platform.database.$client;
  routes.get('/settings/newsletter-time-zone', async c => c.json(await newsletterTimeZone(db)));
  routes.put('/settings/newsletter-time-zone', async c => {
    const input = await readJson(c, changeSchema);
    if ('error' in input) return input.error;
    try {
      const { sessionId, operatorId, version } = await senderWriteAuthority(platform, c.req.raw, c.get('operator').id);
      return c.json(await changeNewsletterTimeZone(db, input.data.timeZone, { type: 'operator', id: operatorId }, async statements => {
        // Lost authority makes the final statement fail, which rolls back the whole batch.
        const guard = db.prepare(`SELECT json_extract('[]','$[mango_authority_lost') WHERE NOT (${permitted})`)
          .bind(sessionId, operatorId, version, Date.now(), operatorId);
        try { return await db.batch([...statements, guard]); } catch (error) {
          if (error instanceof Error && error.message.includes('$[mango_authority_lost')) throw new SenderAuthorityChanged();
          throw error;
        }
      }));
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({ error: 'authority_changed' }, 403);
      throw error;
    }
  });
  return routes;
}
