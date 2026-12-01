import {Hono} from 'hono';
import {z} from 'zod';
import {readJson} from '@/core/api/input';
import type {AuthVariables} from '@/core/features/auth/routes';
import {effectiveRole} from '@/core/features/auth/product-roles';
import {ulid} from '@/core/shared/ids';
import type {Platform} from '@/core/shared/platform';
import {brandKitSchema, storefrontUrl} from './brand-kit';
import {loadBrandKit} from './brand-kit-store';
import {proposeBrandKit} from './brand-proposal';
import {brandHostSources} from './link-host-sources';
import {senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged} from './sender-authority';

const saveSchema = z.object({kit:brandKitSchema,version:z.number().int().nonnegative()}).strict();
const proposeSchema = z.object({website:storefrontUrl}).strict();
const roleGuard = `EXISTS(SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id
  LEFT JOIN operator_product_roles r ON r.operator_id=n.id WHERE n.id=? AND ${effectiveRole} IN ('owner','admin'))`;

export function brandKitRoutes(platform: Platform) {
  const routes = new Hono<{Variables:AuthVariables}>();
  const db = platform.database.$client;
  routes.get('/settings/brand-kit', async c => c.json(await loadBrandKit(db)));
  routes.post('/settings/brand-kit/proposal', async c => {
    const input = await readJson(c, proposeSchema);
    if ('error' in input) return input.error;
    try {
      const proposal = await proposeBrandKit(new URL(input.data.website));
      if (Object.keys(proposal).length === 1) return c.json({error:'no_storefront_branding'}, 422);
      return c.json({proposal});
    } catch {
      return c.json({error:'storefront_unavailable'}, 422);
    }
  });
  routes.put('/settings/brand-kit', async c => {
    const input = await readJson(c, saveSchema);
    if ('error' in input) return input.error;
    const {kit, version} = input.data;
    try {
      const authority = await senderWriteAuthority(platform,c.req.raw,c.get('operator').id);
      const {kit: previous, version: currentVersion} = await loadBrandKit(db);
      if (currentVersion !== version) return c.json({error:'brand_kit_changed'},409);
      const before = brandHostSources(previous);
      const after = brandHostSources(kit);
      const hostChanges = [
        ...before.filter(row => !after.some(next => next.host === row.host)).map(row => ({...row, action:'link-host.source-removed'})),
        ...after.filter(row => !before.some(prior => prior.host === row.host)).map(row => ({...row, action:'link-host.source-added'})),
      ];
      const entries = [
        {id:ulid(), type:'settings', object:'brand-kit', action:'brand-kit.saved', detail:{}},
        ...hostChanges.map(({host, source, action}) => ({id:ulid(), type:'link-host', object:host, action, detail:{host, source}})),
      ];
      const now = Date.now(), updatedAt = Math.max(now, version + 1);
      const permitted = `${senderWriteGuard} AND ${roleGuard}`;
      const guard = [authority.sessionId, authority.operatorId, authority.version, now, authority.operatorId];
      const [saved,,authorized] = await db.batch([
        db.prepare(`INSERT INTO brand_kit(id,kit_json,updated_by,updated_at)
          SELECT 1,?,?,? WHERE ${permitted} AND COALESCE((SELECT updated_at FROM brand_kit WHERE id=1),0)=?
          ON CONFLICT(id) DO UPDATE SET kit_json=excluded.kit_json,updated_by=excluded.updated_by,updated_at=excluded.updated_at`)
          .bind(JSON.stringify(kit),authority.operatorId,updatedAt,...guard,version),
        db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
          SELECT value->>'id',value->>'id',value->>'type',value->>'object',value->>'action','operator',?,value->'detail',?,?
          FROM json_each(?) WHERE changes()=1`)
          .bind(authority.operatorId,now,now,JSON.stringify(entries)),
        db.prepare(`SELECT 1 AS authorized WHERE ${permitted}`).bind(...guard),
      ]);
      if (saved.meta.changes) return c.json({kit,version:updatedAt});
      if (!authorized.results.length) throw new SenderAuthorityChanged();
      return c.json({error:'brand_kit_changed'},409);
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({error:'authority_changed'},403);
      return c.json({error:'brand_kit_save_failed'},500);
    }
  });
  return routes;
}
