import { Hono } from 'hono'
import { z } from 'zod'
import type { AuthVariables } from '../auth/routes'
import { effectiveRole } from '../auth/product-roles'
import { senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged } from '../settings/sender-authority'
import type { Platform } from '@/core/shared/platform'
import { sha256 } from '../lifecycle/digest'
import { latestWelcome } from './welcome-authority'
import { welcomeReport } from './welcome-report'
import { closeWelcome } from './welcome-control'

const limits = z.object({
  maxContacts: z.number().int().min(1).max(10000),
  dailyAttempts: z.number().int().min(1).max(40000),
  usdCentsPerAttempt: z.number().int().min(0).max(10000),
  allowClicks: z.boolean(),
}).strict()
const revision = z.string().regex(/^[A-Za-z0-9-]{1,100}$/)
const control = z.object({
  revision_id: revision, version: z.number().int().positive(), action: z.enum(['pause','retire']),
}).strict()
const settings = z.object({ expectedId: z.string().min(1).max(64), limits: limits.nullable() }).strict()

export async function welcomeSettings(platform: Platform) {
  const db = platform.database.$client
  const row = await db.prepare(`SELECT id,detail_json,(SELECT stopped FROM bs_settings WHERE singleton=1) stopped,
    (SELECT provider_credential_digest FROM welcome_binding WHERE delegation_id=id) AS account
    FROM lifecycle_audit_entries WHERE id=(${latestWelcome})
    AND json_extract(detail_json,'$.business')=(SELECT json_extract(document,'$.business') FROM bs_settings WHERE singleton=1)`)
    .first<{id: string; detail_json: string; account: string|null; stopped:number}>()
  const detail = row && JSON.parse(row.detail_json)
  const choice = limits.safeParse(detail?.limits)
  const provider = platform.config.mailProvider
  const bound = row?.stopped===0 && choice.success && detail.provider === provider
    && row?.account === await sha256(platform.config.mailProviderApiKey)
  return { id: row?.id ?? 'disabled', limits: bound ? choice.data : null, provider }
}

/** An owner sets the maximum price of one provider attempt (zero explicitly
 * attests a no-charge route). A change retires the old commitment, even if
 * the same settings are subsequently restored. */
export function welcomeSettingsRoutes(platform: Platform) {
  const db = platform.database.$client, routes = new Hono<{Variables: AuthVariables}>()
  routes.get('/settings/welcome', async c => {
    if (c.get('operator').role !== 'owner') return c.json({error:'owner_required'},403)
    // Keep withdrawal available even when an erasure blocks reporting.
    const id = c.req.query('revision_id')
    if (id !== undefined) {
      if (!revision.safeParse(id).success) return c.json({error:'invalid_revision'},400)
      if (!await db.prepare('SELECT 1 FROM welcome_runs WHERE revision_id=?').bind(id).first())
        return c.json({error:'welcome_not_found'},404)
      return c.json(await welcomeReport(platform,id))
    }
    // Stop or a provider change can hide effective limits. Keep the saved
    // choice withdrawable without changing the settings bound to previews.
    const choice = await welcomeSettings(platform)
    const [saved,current,retired] = await db.batch([
      db.prepare(`SELECT 1 FROM lifecycle_audit_entries WHERE id=?
        AND json_extract(detail_json,'$.limits') IS NOT NULL`).bind(choice.id),
      db.prepare("SELECT revision_id,state,version FROM welcome_runs WHERE state<>'retired'"),
      db.prepare(`SELECT revision_id FROM welcome_runs WHERE state='retired'
        ORDER BY started_at DESC,rowid DESC LIMIT 1`),
    ])
    return c.json({ ...choice, hasSavedLimits: saved.results.length>0,
      current: current.results[0] ?? null, lastRetired: retired.results[0] ?? null })
  })
  // This is a native stop only. It cannot replace a decision or change limits.
  routes.post('/settings/welcome', async c => {
    const operator = c.get('operator')
    if (operator.role !== 'owner') return c.json({error:'owner_required'},403)
    const input = control.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({error:'invalid_welcome_control'},400)
    const {revision_id,version,action} = input.data
    const state = action === 'pause' ? 'paused' : 'retired'
    try {
      const session = await senderWriteAuthority(platform,c.req.raw,operator.id)
      const now = Date.now()
      const [event] = await db.batch(closeWelcome(db,state,operator.id,'operator',now,
        `w.revision_id=? AND w.version=? AND EXISTS (
          SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
          WHERE n.id=? AND n.status='active' AND ${effectiveRole}='owner' AND ${senderWriteGuard})`,
        [revision_id,version,operator.id,session.sessionId,operator.id,session.version,now]))
      if (!event.meta.changes) return c.json({error:'welcome_changed'},409)
      return c.json({revision_id,state,version:version+1})
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({error:'authority_changed'},403)
      throw error
    }
  })
  routes.put('/settings/welcome', async c => {
    const operator = c.get('operator')
    if (operator.role !== 'owner') return c.json({error:'owner_required'},403)
    const input = settings.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({error:'invalid_welcome_limits'},400)
    const {expectedId, limits} = input.data
    const before = await welcomeSettings(platform)
    if (before.id !== expectedId) return c.json({error:'delegation_changed'},409)
    if (JSON.stringify(before.limits) === JSON.stringify(limits) && limits) return c.json(before)
    try {
      const session = await senderWriteAuthority(platform, c.req.raw, operator.id)
      const now = Date.now(), event = crypto.randomUUID()
      const detail = JSON.stringify({limits, provider: before.provider})
      const [write] = await db.batch([
        db.prepare(`INSERT INTO lifecycle_audit_entries
          (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
          SELECT ?,?,'operator',?,'welcome.delegation','setting','welcome',
            json_set(?,'$.business',json_extract(bs.document,'$.business')),
            MAX(?,COALESCE((SELECT occurred_at+1 FROM lifecycle_audit_entries WHERE id=(${latestWelcome})),0)),?
          FROM bs_settings bs JOIN oa_operators n ON n.id=? LEFT JOIN operator_product_roles r ON r.operator_id=n.id
          WHERE bs.singleton=1 AND (bs.stopped=0 OR ?=1) AND json_extract(bs.document,'$.business') IS NOT NULL
            AND n.status='active' AND ${effectiveRole}='owner' AND ${senderWriteGuard}
            AND COALESCE((SELECT id FROM lifecycle_audit_entries WHERE id=(${latestWelcome})
              AND json_extract(detail_json,'$.business')=json_extract(bs.document,'$.business')),'disabled')=?`)
          .bind(event,event,operator.id,detail,now,now,operator.id,Number(!limits),session.sessionId,operator.id,session.version,now,expectedId),
        db.prepare(`INSERT INTO welcome_binding(singleton,delegation_id,provider_credential_digest)
          SELECT 1,id,? FROM lifecycle_audit_entries WHERE id=?
          ON CONFLICT(singleton) DO UPDATE SET delegation_id=excluded.delegation_id,
            provider_credential_digest=excluded.provider_credential_digest`)
          .bind(limits ? await sha256(platform.config.mailProviderApiKey) : '',event),
        ...closeWelcome(db, 'retired', operator.id, 'operator', now,
          'EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE id=?)', [event]),
      ])
      if (!write.meta.changes) return c.json({error:'authority_changed'},409)
      return c.json(await welcomeSettings(platform))
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({error:'authority_changed'},403)
      throw error
    }
  })
  return routes
}
