import { Hono } from 'hono'
import { z } from 'zod'
import type { Platform } from '@/core/shared/platform'
import type { AuthVariables } from '../auth/routes'
import { effectiveRole } from '../auth/product-roles'
import { senderWriteAuthority, senderWriteGuard, SenderAuthorityChanged } from '../settings/sender-authority'
import { sha256 } from '../lifecycle/digest'
import { closeCustomerFlow } from './welcome-control'
import { limits } from './welcome-settings'
import { knownTriggers, triggerKey } from './customer-triggers'

const words = (maximum: number) => z.string().trim().min(3).max(maximum)
const reasonInput = z.object({
  words: words(1000),
  covers: words(500),
  // Printed in every message, so it carries no markup, link or merge field.
  shown: words(300).refine(value => !/[<>{}\r\n]|https?:/i.test(value)),
  kind: z.enum(['service', 'marketing']),
  triggers: z.array(z.string().regex(triggerKey)).min(1).max(20).transform(values => [...new Set(values)].sort()),
  limits,
}).strict()
const change = z.object({ action: z.enum(['withdraw', 'confirm-connection']) }).strict()

type Row = { id: string; words: string; covers: string; shown: string; kind: 'service' | 'marketing'; triggers_json: string
  limits_json: string; provider: string; connected: number; stopped: number; recorded_by: string; recorded_at: number; withdrawn_at: number | null }

/** Only reasons of the current Business. A changed sending connection or Stop
 * holds a reason, it does not rewrite what the owner recorded. */
export async function customerReasons(platform: Platform) {
  const provider = platform.config.mailProvider ?? '', account = await sha256(platform.config.mailProviderApiKey)
  const { results } = await platform.database.$client.prepare(`SELECT c.*,(c.provider=?1 AND c.provider_credential_digest=?2) connected,b.stopped
    FROM customer_reasons c JOIN bs_settings b ON b.singleton=1 AND json_extract(b.document,'$.business')=c.business
    ORDER BY c.withdrawn_at IS NOT NULL,c.recorded_at DESC,c.id LIMIT 200`).bind(provider, account).all<Row>()
  return results.map(row => ({
    id: row.id, words: row.words, covers: row.covers, shown: row.shown, kind: row.kind,
    triggers: JSON.parse(row.triggers_json) as string[], limits: JSON.parse(row.limits_json) as z.infer<typeof limits>,
    provider: row.provider, recordedAt: row.recorded_at,
    state: row.withdrawn_at ? 'withdrawn' as const : row.stopped ? 'stopped' as const
      : row.connected && provider ? 'usable' as const : 'connection_changed' as const,
  }))
}
export type CustomerReason = Awaited<ReturnType<typeof customerReasons>>[number]

/** The owner's own act. Agents can read a reason and rely on it. They cannot record one. */
export function customerReasonRoutes(platform: Platform) {
  const db = platform.database.$client, routes = new Hono<{ Variables: AuthVariables }>()
  const actor = `FROM bs_settings bs JOIN oa_operators n ON n.id=? LEFT JOIN operator_product_roles r ON r.operator_id=n.id
    WHERE bs.singleton=1 AND json_extract(bs.document,'$.business') IS NOT NULL
      AND n.status='active' AND ${effectiveRole}='owner' AND ${senderWriteGuard}`
  const list = async () => ({ provider: platform.config.mailProvider ?? null, reasons: await customerReasons(platform),
    known: await knownTriggers(db),
    flows: (await db.prepare(`SELECT w.revision_id,w.reason_id,w.state,w.version,d.name FROM customer_flow_runs w
      JOIN flow_draft_revisions d ON d.id=w.revision_id WHERE w.state<>'retired' ORDER BY w.started_at DESC LIMIT 200`).all()).results })
  const audit = (action: string, id: string, operator: string, now: number, detail: unknown) => db.prepare(`INSERT INTO lifecycle_audit_entries
    (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
    SELECT ?,?,'operator',?,?,'setting',?,?,?,? WHERE changes()>0`)
    .bind(...Array(2).fill(crypto.randomUUID()), operator, action, id, JSON.stringify(detail), now, now)

  routes.use('/settings/customer-reasons/*', async (c, next) => {
    if (c.get('operator').role !== 'owner') return c.json({ error: 'owner_required' }, 403)
    try { return await next() } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({ error: 'authority_changed' }, 403)
      throw error
    }
  })
  routes.get('/settings/customer-reasons', async c => c.json(await list()))
  routes.post('/settings/customer-reasons', async c => {
    const input = reasonInput.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: 'invalid_reason', fields: [...new Set(input.error.issues.map(issue => String(issue.path[0] ?? 'reason')))] }, 400)
    const operator = c.get('operator'), session = await senderWriteAuthority(platform, c.req.raw, operator.id)
    const now = Date.now(), id = crypto.randomUUID(), value = input.data
    const [saved] = await db.batch([
      db.prepare(`INSERT INTO customer_reasons(id,business,words,covers,shown,kind,triggers_json,limits_json,provider,
          provider_credential_digest,recorded_by,recorded_at)
        SELECT ?,json_extract(bs.document,'$.business'),?,?,?,?,?,?,?,?,n.id,? ${actor} AND bs.stopped=0`)
        .bind(id, value.words, value.covers, value.shown, value.kind, JSON.stringify(value.triggers), JSON.stringify(value.limits),
          platform.config.mailProvider ?? '', await sha256(platform.config.mailProviderApiKey), now,
          operator.id, session.sessionId, operator.id, session.version, now),
      audit('customer-reason.recorded', id, operator.id, now, { kind: value.kind, triggers: value.triggers, limits: value.limits }),
    ])
    return saved.meta.changes ? c.json({ id, ...await list() }, 201) : c.json({ error: 'authority_changed' }, 409)
  })
  routes.put('/settings/customer-reasons/:id', async c => {
    const input = change.safeParse(await c.req.json().catch(() => null))
    if (!input.success) return c.json({ error: 'invalid_change' }, 400)
    const operator = c.get('operator'), session = await senderWriteAuthority(platform, c.req.raw, operator.id)
    const id = c.req.param('id'), now = Date.now(), withdraw = input.data.action === 'withdraw'
    const guard = `WHERE id=? AND withdrawn_at IS NULL AND EXISTS(SELECT 1 ${actor}
      AND json_extract(bs.document,'$.business')=customer_reasons.business ${withdraw ? '' : 'AND bs.stopped=0'})`
    const proof = [id, operator.id, session.sessionId, operator.id, session.version, now]
    const [saved] = await db.batch([
      withdraw ? db.prepare(`UPDATE customer_reasons SET withdrawn_by=?,withdrawn_at=? ${guard}`).bind(operator.id, now, ...proof)
        : db.prepare(`UPDATE customer_reasons SET provider=?,provider_credential_digest=? ${guard}`)
          .bind(platform.config.mailProvider ?? '', await sha256(platform.config.mailProviderApiKey), ...proof),
      audit(withdraw ? 'customer-reason.withdrawn' : 'customer-reason.connection-confirmed', id, operator.id, now, {}),
    ])
    if (!saved.meta.changes) return c.json({ error: 'reason_changed' }, 409)
    // The handoff already refuses a withdrawn reason. Settle what was waiting.
    if (withdraw) for (const { revision_id } of (await db.prepare("SELECT revision_id FROM customer_flow_runs WHERE reason_id=? AND state<>'retired'")
      .bind(id).all<{ revision_id: string }>()).results) {
      await db.batch(closeCustomerFlow(db, 'retired', operator.id, 'operator', now, 'w.revision_id=?', [revision_id]))
    }
    return c.json(await list())
  })
  return routes
}
