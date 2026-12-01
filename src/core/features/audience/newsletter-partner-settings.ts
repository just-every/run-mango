import { Hono } from 'hono';
import type { AuthVariables } from '@/core/features/auth/routes';
import { effectiveRole } from '@/core/features/auth/product-roles';
import { senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged } from '@/core/features/settings/sender-authority';
import { seal } from '@/core/features/store/stripe/secrets';
import type { Platform } from '@/core/shared/platform';
import { ulid } from '@/core/shared/ids';
import { newsletterOrigin, newsletterPartners, partnerOrigin, partnerPairing, partnerPairingFingerprint, partnerSettings, recommendationReference } from './newsletter-partners';

export function newsletterPartnerSettings(platform: Platform) {
  const routes = new Hono<{Variables: AuthVariables}>();
  const db = platform.database.$client;
  const guard = `${senderWriteGuard} AND EXISTS(
    SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id LEFT JOIN operator_product_roles r ON r.operator_id=n.id
    WHERE n.id=? AND ${effectiveRole} IN ('owner','admin'))`;

  function audit(origin: string, action: string, actor: string, detail: object, now: number) {
    const id = ulid(now);
    return db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'newsletter-partner',id,?,'operator',?,?,?,? FROM newsletter_partners WHERE origin=? AND changes()=1`)
      .bind(id,id,action,actor,JSON.stringify(detail),now,now,origin);
  }

  routes.get('/audience/signup/partners', async context => context.json({
    partners: (await newsletterPartners(db)).map(({origin,name,offered,disconnected_at}) =>
      ({origin,name,offered:Boolean(offered),disconnected:disconnected_at !== null})),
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
      const authority = [actor.sessionId, actor.operatorId, actor.version, now, actor.operatorId];
      let save: D1PreparedStatement;
      if (pairing) {
        const fingerprint = await partnerPairingFingerprint(platform, pairing);
        const otherCodes = await db.prepare(`SELECT pairing_cipher FROM newsletter_partners
          WHERE origin<>? AND pairing_fingerprint IS NULL AND disconnected_at IS NULL`).bind(origin).all<{pairing_cipher:string}>();
        for (const other of otherCodes.results) {
          if (await partnerPairing(platform, other) === pairing) return context.json({error:'partner_pairing_in_use'},409);
        }
        save = db.prepare(`INSERT INTO newsletter_partners(id,origin,name,offered,pairing_cipher,incoming_reference,outgoing_reference,updated_at,pairing_fingerprint)
          SELECT ?,?,?,?,?,?,?,?,? WHERE ${guard}
            AND NOT EXISTS(SELECT 1 FROM newsletter_partners WHERE pairing_fingerprint=? AND origin<>?)
            AND (EXISTS(SELECT 1 FROM newsletter_partners WHERE origin=? AND disconnected_at IS NULL)
              OR (SELECT count(*) FROM newsletter_partners WHERE disconnected_at IS NULL)<10)
          ON CONFLICT(origin) DO UPDATE SET name=excluded.name,offered=excluded.offered,pairing_cipher=excluded.pairing_cipher,
            incoming_reference=excluded.incoming_reference,outgoing_reference=excluded.outgoing_reference,updated_at=excluded.updated_at,
            pairing_fingerprint=excluded.pairing_fingerprint,disconnected_at=NULL RETURNING id`)
          .bind(ulid(now), origin, name, Number(offered), await seal(pairing, `newsletter-partners:${platform.config.sessionSigningKey}`),
            await recommendationReference(pairing, origin, self), await recommendationReference(pairing, self, origin),
            now, fingerprint, ...authority, fingerprint, origin, origin);
      } else {
        save = db.prepare(`UPDATE newsletter_partners SET name=?,offered=?,updated_at=?
          WHERE origin=? AND disconnected_at IS NULL AND ${guard} RETURNING id`)
          .bind(name, Number(offered), now, origin, ...authority);
      }
      const [changed] = await db.batch([
        save,
        audit(origin,'newsletter.partner.saved',operator.id,{offered,pairingChanged:Boolean(pairing)},now),
      ]);
      if (!changed.results.length) return context.json({error: 'partner_save_refused'}, 409);
      return context.json({origin,name,offered,disconnected:false});
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return context.json({error: 'partner_authority_changed'}, 403);
      throw error;
    }
  });
  routes.delete('/audience/signup/partners', async context => {
    const value = context.req.query('origin');
    if (!value) return context.json({error:'invalid_partner_origin'},400);
    let origin: string;
    try { origin = partnerOrigin(value, platform.config.local === true); }
    catch { return context.json({error:'invalid_partner_origin'},400); }
    const operator = context.get('operator');
    try {
      const actor = await senderWriteAuthority(platform, context.req.raw, operator.id), now = Date.now();
      const [changed] = await db.batch([
        db.prepare(`UPDATE newsletter_partners SET offered=0,pairing_cipher='',outgoing_reference='',disconnected_at=?,updated_at=?
          WHERE origin=? AND disconnected_at IS NULL AND ${guard} RETURNING id`)
          .bind(now,now,origin,actor.sessionId,actor.operatorId,actor.version,now,actor.operatorId),
        audit(origin,'newsletter.partner.disconnected',operator.id,{},now),
        db.prepare(`DELETE FROM newsletter_partner_signups WHERE changes()=1
          AND partner_id=(SELECT id FROM newsletter_partners WHERE origin=?)`).bind(origin),
      ]);
      if (!changed.results.length) return context.json({error:'partner_disconnect_refused'},409);
      return context.body(null,204);
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return context.json({error:'partner_authority_changed'},403);
      throw error;
    }
  });
  return routes;
}
