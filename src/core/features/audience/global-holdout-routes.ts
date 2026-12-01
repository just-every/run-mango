import {Hono} from 'hono';
import {z} from 'zod';
import type {AuthVariables} from '@/core/features/auth/routes';
import {effectiveRole} from '@/core/features/auth/product-roles';
import {senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged} from '@/core/features/settings/sender-authority';
import type {Platform} from '@/core/shared/platform';
import {activeHoldout, latestHoldout, utcDayMs, type Holdout, type HoldoutSettings} from './global-holdout';

const settingsSchema = z.union([
  z.object({percentage: z.literal(0), endDate: z.null()}).strict(),
  z.object({percentage: z.number().int().min(1).max(100), endDate: z.iso.date()}).strict(),
]);

function settingsFor(holdout: Holdout | null): HoldoutSettings {
  return holdout
    ? {percentage: holdout.percentage, endDate: new Date(holdout.endsAt - utcDayMs).toISOString().slice(0, 10)}
    : {percentage: 0, endDate: null};
}

export function globalHoldoutRoutes(platform: Platform) {
  const routes = new Hono<{Variables: AuthVariables}>();
  const db = platform.database.$client;
  const path = '/settings/global-holdout';

  routes.get(path, async c => c.json({policy: settingsFor(await activeHoldout(db, new Date()))}));
  routes.put(path, async c => {
    const input = settingsSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({error: 'invalid_global_holdout'}, 400);
    const policy = input.data;
    const endsAt = policy.endDate === null ? null : Date.parse(`${policy.endDate}T00:00:00Z`) + utcDayMs;
    const actor = c.get('operator').id;
    try {
      const authority = await senderWriteAuthority(platform, c.req.raw, actor);
      const latest = await latestHoldout(db);
      const now = Date.now();
      if (endsAt !== null && endsAt <= now) return c.json({error: 'holdout_end_in_past'}, 400);
      const active = latest && latest.endsAt > now ? latest : null;
      if ((active?.percentage ?? 0) === policy.percentage && (active?.endsAt ?? null) === endsAt) {
        return c.json({policy});
      }
      const key = crypto.randomUUID();
      const ownerGuard = `EXISTS (SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id
        LEFT JOIN operator_product_roles r ON r.operator_id=n.id WHERE n.id=? AND ${effectiveRole}='owner')`;
      const authorized = 'EXISTS (SELECT 1 FROM lifecycle_audit_entries WHERE operation_key=?)';
      const writes = [db.prepare(`INSERT INTO lifecycle_audit_entries
        (id, operation_key, actor_type, actor_id, action, entity_type, entity_id, detail_json, occurred_at, created_at)
        SELECT ?,?,'operator',?,'audience.global-holdout-changed','setting','global-holdout',?,?,?
        WHERE ${senderWriteGuard} AND ${ownerGuard}
          AND (SELECT id FROM global_holdouts ORDER BY id DESC LIMIT 1) IS ?
          AND (SELECT ends_at FROM global_holdouts ORDER BY id DESC LIMIT 1) IS ?`)
        .bind(key, key, actor, JSON.stringify(policy), now, now, authority.sessionId, actor, authority.version, now,
          actor, latest?.id ?? null, latest?.endsAt ?? null)];
      const keepCohort = active?.percentage === policy.percentage;
      if (active) {
        writes.push(db.prepare(`UPDATE global_holdouts SET ends_at=? WHERE id=? AND ${authorized}`)
          .bind(keepCohort ? endsAt : now, active.id, key));
      }
      if (endsAt !== null && !keepCohort) {
        writes.push(
          db.prepare(`INSERT INTO global_holdouts (seed, percentage, started_at, ends_at)
            SELECT ?,?,?,? WHERE ${authorized}`).bind(key, policy.percentage, now, endsAt, key),
          db.prepare(`INSERT INTO global_holdout_contacts (holdout_id, contact_id)
            SELECT h.id, c.id FROM global_holdouts h CROSS JOIN contacts c
            WHERE h.seed=? AND (c.email_status='subscribed' OR c.sms_status='subscribed')`).bind(key),
        );
      }
      // Campaign approval and the atomic handoff both use this same audience fence.
      writes.push(db.prepare(`UPDATE audience_source_authority SET generation=generation+1 WHERE id=1 AND ${authorized}`).bind(key));
      const [audit] = await db.batch(writes);
      if (!audit.meta.changes) return c.json({error: 'holdout_settings_changed'}, 409);
      return c.json({policy});
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({error: 'authority_changed'}, 403);
      throw error;
    }
  });
  return routes;
}
