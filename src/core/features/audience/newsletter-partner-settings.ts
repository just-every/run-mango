import { Hono } from 'hono';
import type { AuthVariables } from '@/core/features/auth/routes';
import { effectiveRole } from '@/core/features/auth/product-roles';
import { senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged } from '@/core/features/settings/sender-authority';
import { seal } from '@/core/features/store/stripe/secrets';
import type { Platform } from '@/core/shared/platform';
import { ulid } from '@/core/shared/ids';
import { newsletterOrigin, newsletterPartners, partnerOrigin, partnerSettings, recommendationReference } from './newsletter-partners';

export function newsletterPartnerSettings(platform: Platform) {
  const routes = new Hono<{Variables: AuthVariables}>();
  const db = platform.database.$client;
  routes.get('/audience/signup/partners', async context => context.json({
    partners: (await newsletterPartners(db)).map(({origin,name,offered}) => ({origin,name,offered:Boolean(offered)})),
  }));
  routes.put('/audience/signup/partners', async context => {
    const parsed = partnerSettings.safeParse(await context.req.json().catch(() => null));
    if (!parsed.success) return context.json({error: 'invalid_newsletter_partner'}, 400);
    const self = newsletterOrigin(platform, context.req.raw);
    const {name, offered, pairing} = parsed.data;
    let origin: string;
    try { origin = partnerOrigin(parsed.data.origin, platform.config.local === true); }
    catch { return context.json({error: 'invalid_partner_origin'}, 400); }
    if (origin === self) return context.json({error: 'invalid_partner_origin'}, 400);

    const operator = context.get('operator');
    try {
      const actor = await senderWriteAuthority(platform, context.req.raw, operator.id);
      const now = Date.now();
      const guard = `${senderWriteGuard} AND EXISTS(
        SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id LEFT JOIN operator_product_roles r ON r.operator_id=n.id
        WHERE n.id=? AND ${effectiveRole} IN ('owner','admin'))`;
      const authority = [actor.sessionId, actor.operatorId, actor.version, now, actor.operatorId];
      const save = pairing
        ? db.prepare(`INSERT INTO newsletter_partners(id,origin,name,offered,pairing_cipher,incoming_reference,outgoing_reference,updated_at)
            SELECT ?,?,?,?,?,?,?,? WHERE ${guard}
              AND (EXISTS(SELECT 1 FROM newsletter_partners WHERE origin=?) OR (SELECT count(*) FROM newsletter_partners)<10)
            ON CONFLICT(origin) DO UPDATE SET name=excluded.name,offered=excluded.offered,pairing_cipher=excluded.pairing_cipher,
              incoming_reference=excluded.incoming_reference,outgoing_reference=excluded.outgoing_reference,updated_at=excluded.updated_at RETURNING id`)
          .bind(ulid(now), origin, name, Number(offered), await seal(pairing, `newsletter-partners:${platform.config.sessionSigningKey}`),
            await recommendationReference(pairing, origin, self), await recommendationReference(pairing, self, origin), now, ...authority, origin)
        : db.prepare(`UPDATE newsletter_partners SET name=?,offered=?,updated_at=? WHERE origin=? AND ${guard} RETURNING id`)
          .bind(name, Number(offered), now, origin, ...authority);
      const auditId = ulid(now);
      const [changed] = await db.batch([
        save,
        db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
          SELECT ?,?,'newsletter-partner',id,'newsletter.partner.saved','operator',?,?,?,? FROM newsletter_partners
          WHERE origin=? AND changes()=1`)
          .bind(auditId,auditId,operator.id,JSON.stringify({offered,pairingChanged:Boolean(pairing)}),now,now,origin),
      ]);
      if (!changed.results.length) return context.json({error: 'partner_save_refused'}, 409);
      return context.json({origin,name,offered});
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return context.json({error: 'partner_authority_changed'}, 403);
      throw error;
    }
  });
  return routes;
}
