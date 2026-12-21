import type { Platform } from '@/core/shared/platform'
import type { ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { effectiveRole } from '../auth/product-roles'
import type { SegmentRecord } from './segment-changes'

export const handoverInput = {
  type: 'string', format: 'uuid',
  description: 'Only for another agent’s segment. Copy the owner’s current handover ID from Settings. Use the same Business consent and segments:read on every call.',
}

// Keep owner decisions separate from segment revisions. Withdrawal or replacement
// changes the ID even when the owner later picks the same agent and consent.
export const latestHandover = `SELECT id FROM lifecycle_audit_entries
  WHERE entity_type='setting' AND entity_id='segment-handover:'||?
  ORDER BY occurred_at DESC,rowid DESC LIMIT 1`

// A successful proposal identifies the intended Business grant without asking
// the owner to transcribe credentials. Its scopes cap the handover. It does
// not authorize a subsequent operation, which needs its own door decision.
export function proposal(platform: Platform, record: SegmentRecord) {
  const { agent, sponsor, business } = record.steward
  const site = platform.agentInstallation!
  return {
    sql: `FROM agent_door_audit d
      JOIN agent_door_relay m ON m.decision_id=d.id
      JOIN agent_door_agents a ON a.id=d.agent AND a.revoked=0
      JOIN oa_operators n ON n.id=a.sponsor AND n.status='active' AND n.role='owner'
      LEFT JOIN operator_product_roles r ON r.operator_id=n.id
      JOIN bs_settings b ON b.singleton=1 AND b.stopped=0 AND json_extract(b.document,'$.business')=m.business
      JOIN agent_door_state p ON p.id=1 AND p.local_paused=0
      WHERE d.agent<>? AND a.sponsor=? AND ${effectiveRole}='owner' AND m.business=?
        AND json_extract(d.row,'$.sponsor.id')=a.sponsor
        AND json_extract(d.row,'$.door')='mcp' AND json_extract(d.row,'$.outcome')='done'
        AND json_extract(d.row,'$.tool')='mango.segments.preview' AND json_extract(d.row,'$.resource') IS NULL
        AND json_extract(d.row,'$.consent') IS NOT NULL AND json_extract(d.row,'$.client_id') IS NOT NULL
        AND EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value='segments:read')
        AND json_extract(p.envelope,'$.business')=m.business
        AND json_extract(p.envelope,'$.iss')=? AND json_extract(p.envelope,'$.sub')=? AND json_extract(p.envelope,'$.aud')=?
        AND json_extract(p.envelope,'$.paused')=0 AND json_extract(p.envelope,'$.exp')>unixepoch()
        AND NOT EXISTS (SELECT 1 FROM json_each(p.envelope,'$.revoked.agents') WHERE value=d.agent)
        AND NOT EXISTS (SELECT 1 FROM json_each(p.envelope,'$.revoked.consents') WHERE value=json_extract(d.row,'$.consent'))`,
    bindings: [agent, sponsor, business, site.issuer, site.id, site.origin],
  }
}

export type HandoverScope = 'segments:read' | 'segments:write' | 'campaigns:write'

export async function permitsHandover(platform: Platform, record: SegmentRecord, id: string,
  ctx?: ToolContext, scope: HandoverScope = 'segments:read') {
  if (!record.current || (ctx && (!ctx.scopes.includes('segments:read') || !ctx.scopes.includes(scope)))) return false
  const grant = proposal(platform, record)
  const caller = ctx ? `AND d.agent=? AND json_extract(d.row,'$.consent')=? AND json_extract(d.row,'$.client_id')=?
    AND EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value=?)` : ''
  const row = await platform.database.$client.prepare(`SELECT 1 FROM lifecycle_audit_entries h
    WHERE h.id=? AND h.id=(${latestHandover}) AND h.actor_id=? AND h.action='segment.delegated'
      AND json_extract(h.detail_json,'$.list')='newsletter'
      AND json_extract(h.detail_json,'$.installation')=? AND json_extract(h.detail_json,'$.business')=?
      AND (json_extract(h.detail_json,'$.revision')=? OR h.id=?)
      AND EXISTS (SELECT 1 ${grant.sql} AND d.id=json_extract(h.detail_json,'$.decisionId') ${caller})`)
    .bind(id, record.id, record.steward.sponsor, record.steward.installation, record.steward.business,
      record.revision, record.editedUnder ?? null, ...grant.bindings,
      ...(ctx ? [ctx.agent.id, ctx.consent ?? null, ctx.clientId ?? null, scope] : [])).first()
  return !!row
}
