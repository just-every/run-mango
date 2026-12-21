import { Hono } from 'hono'
import { z } from 'zod'
import type { Platform } from '@/core/shared/platform'
import { ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import type { AuthVariables } from '../auth/routes'
import { effectiveRole } from '../auth/product-roles'
import { SenderAuthorityChanged, senderWriteAuthority, senderWriteGuard } from '../settings/sender-authority'
import { exactSegment } from './segment-authority'
import { segmentRecord, type SegmentRecord } from './segment-changes'
import { latestHandover, permitsHandover, proposal } from './segment-handover'

const path = '/settings/segment-handover/:id'
const input = z.object({
  list: z.literal('newsletter'), revision: z.uuid(), expectedId: z.union([z.literal('disabled'), z.uuid()]),
  decisionId: z.uuid().nullable(),
}).strict()

async function sponsored(platform: Platform, id: string, owner: string) {
  if (!/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)) return null
  try {
    const record = await segmentRecord(platform, id)
    return record.current && record.steward.sponsor === owner ? record : null
  } catch (error) {
    if (error instanceof ToolRefusal) return null
    throw error
  }
}

async function settings(platform: Platform, record: SegmentRecord) {
  const db = platform.database.$client
  const grant = proposal(platform, record)
  const [events, proposals] = await db.batch([
    db.prepare(`SELECT id,action,occurred_at AS at,actor_id AS owner,
      json_extract(detail_json,'$.agent') agent,json_extract(detail_json,'$.revision') revision,
      json_extract(detail_json,'$.decisionId') decisionId FROM lifecycle_audit_entries
      WHERE entity_type='setting' AND entity_id='segment-handover:'||?
      ORDER BY occurred_at DESC,rowid DESC LIMIT 10`).bind(record.id),
    db.prepare(`SELECT d.id AS decisionId,d.agent,json_extract(d.row,'$.agent.name') name,d.at,
      EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value='segments:write') AS edit,
      EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value='campaigns:write') AS draft
      ${grant.sql} ORDER BY d.sequence DESC LIMIT 30`).bind(...grant.bindings),
  ])
  const latest = events.results[0] as { id: string } | undefined
  const active = latest && await permitsHandover(platform, record, String(latest.id))
  return { segmentId: record.id, revision: record.revision, creator: record.steward.agent, list: 'newsletter',
    expectedId: latest?.id ?? 'disabled', active: !!active, history: events.results, proposals: proposals.results }
}

export function segmentSettingsRoutes(platform: Platform) {
  const routes = new Hono<{ Variables: AuthVariables }>()
  routes.get(path, async c => {
    const owner = c.get('operator')
    if (owner.role !== 'owner') return c.json({ error: 'owner_required' }, 403)
    const record = await sponsored(platform, c.req.param('id'), owner.id)
    if (!record) return c.json({ error: 'segment_unavailable' }, 404)
    return c.json(await settings(platform, record))
  })
  routes.put(path, async c => {
    const owner = c.get('operator')
    if (owner.role !== 'owner') return c.json({ error: 'owner_required' }, 403)
    const request = input.safeParse(await c.req.json().catch(() => null))
    if (!request.success) return c.json({ error: 'invalid_request' }, 400)
    const { decisionId, expectedId, revision, list } = request.data
    const record = await sponsored(platform, c.req.param('id'), owner.id)
    if (!record || record.revision !== revision) return c.json({ error: 'segment_changed' }, 409)
    try {
      const session = await senderWriteAuthority(platform, c.req.raw, owner.id)
      const db = platform.database.$client
      const now = Date.now(), id = crypto.randomUUID()
      const grant = proposal(platform, record), exact = exactSegment(record)
      const { business, installation } = record.steward
      const detail = JSON.stringify({ business, installation, list, revision, decisionId, previous: expectedId })
      // The owner selects an existing decision. Neither the caller nor a
      // display name supplies an agent, consent, sponsor or scope.
      const source = decisionId ? `SELECT d.agent ${grant.sql} AND d.id=?`
        : `SELECT json_extract(detail_json,'$.agent') AS agent FROM lifecycle_audit_entries WHERE id=? AND action='segment.delegated'`
      const write = await db.prepare(`INSERT INTO lifecycle_audit_entries
        (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'operator',?,?,'setting','segment-handover:'||?,json_set(?,'$.agent',choice.agent),
          MAX(?,COALESCE((SELECT occurred_at+1 FROM lifecycle_audit_entries WHERE id=?),0)),?
        FROM (${source}) choice JOIN oa_operators n ON n.id=? LEFT JOIN operator_product_roles r ON r.operator_id=n.id
        WHERE n.status='active' AND n.role='owner' AND ${effectiveRole}='owner' AND ${senderWriteGuard}
          AND COALESCE((${latestHandover}),'disabled')=? AND ${exact.sql}`)
        .bind(id, id, owner.id, decisionId ? 'segment.delegated' : 'segment.withdrawn', record.id, detail, now, expectedId, now,
          ...(decisionId ? [...grant.bindings, decisionId] : [expectedId]), owner.id, session.sessionId, owner.id, session.version, now,
          record.id, expectedId, ...exact.bindings).run()
      if (!write.meta.changes) return c.json({ error: 'handover_changed' }, 409)
      return c.json(await settings(platform, record))
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return c.json({ error: 'authority_changed' }, 403)
      throw error
    }
  })
  return routes
}
