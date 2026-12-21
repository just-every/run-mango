import type { Hono } from 'hono'
import { z } from 'zod'
import { hmacSha256 } from '@/core/platform/crypto'
import type { Platform } from '@/core/shared/platform'
import { effectiveRole } from '../auth/product-roles'
import type { AuthVariables } from '../auth/routes'
import { senderWriteAuthority, senderWriteGuard } from '../settings/sender-authority'
import { anchor, continuedPair, identity, source, type Anchor } from './preference-evidence'

const endpoint = '/contacts/:id/preference-access/:evidence'
const id = z.string().regex(/^[A-Za-z0-9_:-]{1,200}$/)
const choice = z.discriminatedUnion('action', [
  z.object({ action: z.literal('withdraw'), revision: z.uuid() }).strict(),
  z.object({ action: z.literal('continue'), revision: z.union([z.literal('none'), z.uuid()]),
    selection: z.string().regex(/^[A-Za-z0-9_-]{43}$/), decision_id: z.uuid() }).strict(),
])
const owner = `EXISTS(SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
  WHERE n.id=? AND n.status='active' AND n.role='owner' AND ${effectiveRole}='owner') AND ${senderWriteGuard}`

// The audit identifies an existing scoped Business consent, never the reader.
// Only the owner's separate selection identifies what that agent may observe.
const admit = `SELECT json_extract(h.row,'$.consent') FROM agent_door_audit h
  JOIN agent_door_relay m ON m.decision_id=h.id
  JOIN agent_door_agents a ON a.id=h.agent AND a.revoked=0
  WHERE h.id=? AND h.agent=? AND a.sponsor=? AND m.business=json_extract(d.envelope,'$.business')
    AND json_extract(h.row,'$.sponsor.id')=a.sponsor AND json_extract(h.row,'$.door')='mcp'
    AND json_extract(h.row,'$.tool')='mango.subscribers.preference'
    AND json_extract(h.row,'$.consent')<>''
    AND ((json_extract(h.row,'$.outcome')='done' AND json_extract(h.row,'$.approval') IS NULL)
      OR EXISTS(SELECT 1 FROM agent_door_approvals p WHERE p.id=json_extract(h.row,'$.approval.id')
        AND p.state='executed' AND json_extract(p.saved,'$.decision_id')=h.id
        AND json_extract(p.saved,'$.businessAuthority') IS NOT NULL
        AND json_extract(p.saved,'$.withdrawn') IS NULL AND json_extract(p.saved,'$.expires_at')>?))
    AND EXISTS(SELECT 1 FROM json_each(h.row,'$.scopes') WHERE value='preferences:read')
    AND json_extract(h.row,'$.revision')=json_extract(d.envelope,'$.revision')
    AND h.at>=? AND d.local_paused=0 AND json_extract(d.envelope,'$.paused')=0
    AND json_extract(d.envelope,'$.exp')*1000>?
    AND NOT EXISTS(SELECT 1 FROM json_each(d.envelope,'$.revoked.agents') WHERE value=a.id)
    AND NOT EXISTS(SELECT 1 FROM json_each(d.envelope,'$.revoked.consents') WHERE value=json_extract(h.row,'$.consent'))`

export function preferenceAccess(routes: Hono<{ Variables: AuthVariables }>, db: D1Database, platform: Platform) {
  routes.on(['GET', 'POST'], endpoint, async context => {
    const sponsor = context.get('operator')
    const installation = platform.agentInstallation
    if (sponsor.role !== 'owner' || !installation) return context.json({ error: 'forbidden' }, 403)
    const params = z.object({ id, evidence: id }).safeParse(context.req.param())
    const query = z.object({ agent_id: z.string().min(1).max(200) }).strict().safeParse(context.req.query())
    if (!params.success || !query.success || context.req.queries('agent_id')?.length !== 1) return context.json({ error: 'invalid_request' }, 400)
    const agent = query.data.agent_id
    const { id: contact, evidence } = params.data
    const target = [evidence, sponsor.id, agent]
    const bindings = [evidence, contact, installation.issuer, installation.id, installation.origin]
    const secret = platform.config.contactHashSalt
    const unavailable = () => context.json({ error: 'unavailable' }, 409)
    const current = () => db.prepare(`SELECT generation,locator,ended,consent,request_digest FROM preference_access
      WHERE evidence=? AND sponsor=? AND agent=?`).bind(...target)
      .first<{ generation: string; locator: string; ended: string | null; consent: string; request_digest: string }>()
    const row = await db.prepare(`SELECT ${anchor} ${source} AND c.id=?2
      AND EXISTS(SELECT 1 FROM agent_door_agents WHERE id=?6 AND sponsor=?7 AND revoked=0)`)
      .bind(...bindings, agent, sponsor.id).first<Anchor>()
    if (!row) return unavailable()
    const binding = await identity(row)
    const selection = (revision: string) => hmacSha256(secret, JSON.stringify([
      'preference-selection', installation, ...target, binding, revision,
    ]))
    if (context.req.method === 'GET') {
      const saved = await current()
      const revision = saved?.generation ?? 'none'
      return context.json({ revision, continued: saved?.ended === null, selection: saved?.ended === null ? null : await selection(revision),
        sender: row.sender, category: row.topic })
    }
    const input = choice.safeParse(await context.req.json().catch(() => null))
    if (!input.success) return context.json({ error: 'invalid_request' }, 400)
    const request = input.data
    const session = await senderWriteAuthority(platform, context.req.raw, sponsor.id)
    const now = Date.now()
    const guard = [sponsor.id, session.sessionId, sponsor.id, session.version, now]
    if (request.action === 'withdraw') {
      const ended = await db.prepare(`UPDATE preference_access SET ended='withdrawn'
        WHERE evidence=? AND sponsor=? AND agent=? AND generation=? AND (ended IS NULL OR ended='withdrawn')
          AND EXISTS(SELECT 1 FROM consent_evidence WHERE id=? AND contact_id=?) AND ${owner}`)
        .bind(...target, request.revision, evidence, contact, ...guard).run()
      return ended.meta.changes ? context.json({ continued: false, revision: request.revision }) : unavailable()
    }
    if (request.selection !== await selection(request.revision)) return unavailable()
    const digest = await hmacSha256(secret, JSON.stringify(request))
    // Compare the entire inspected anchor and generation in the write. An
    // identical retry can recover the winner, but can never replace it.
    await db.prepare(`INSERT OR REPLACE INTO preference_access
      (evidence,sponsor,agent,consent,generation,locator,request_digest,granted_at)
      SELECT ?1,?6,?7,auth.consent,?,?,?,? FROM (
        SELECT ${anchor}, (${admit}) consent ${source} AND c.id=?2
      ) auth WHERE auth.consent IS NOT NULL AND ${owner}
      AND business=? AND created=? AND recorded=? AND address=? AND destination=? AND sender=? AND topic=? AND merges=?
      AND coalesce((SELECT generation FROM preference_access WHERE evidence=?1 AND sponsor=?6 AND agent=?7),'none')=?
      AND NOT EXISTS(SELECT 1 FROM preference_access WHERE evidence=?1 AND sponsor=?6 AND agent=?7 AND ended IS NULL)`)
      .bind(...bindings, sponsor.id, agent, crypto.randomUUID(), crypto.randomUUID(), digest, now,
        request.decision_id, agent, sponsor.id, new Date(now).toISOString(), new Date(now - 86_400_000).toISOString(), now, ...guard,
        row.business, row.created, row.recorded, row.address, row.destination, row.sender, row.topic, row.merges, request.revision).run()
    const saved = await current()
    if (!saved || saved.ended !== null || saved.request_digest !== digest) return unavailable()
    const pair = await continuedPair(secret, installation, sponsor.id, agent, saved.consent, saved.locator, evidence, row)
    return context.json({ continued: true, revision: saved.generation, ...pair })
  })
}
