import { latestSegmentReceipt } from '../audience/segment-store'
import { sha256, stableJson } from '@/core/shared/ids'
import type { Platform } from '@/core/shared/platform'
import type { ToolContext, UndoContext } from '../../../vendor/base/agent-door/index.ts'
import { effectiveRole } from '../auth/product-roles'

export async function segmentInstallation(platform: Platform) {
  const row = await platform.database.$client.prepare(
    "SELECT json_extract(document,'$.business') business FROM bs_settings WHERE singleton=1",
  ).first<{ business: string }>()
  if (!row?.business || !platform.agentInstallation) return null
  return { business: row.business, installation: await sha256(stableJson(platform.agentInstallation)) }
}

// The door owns classification, limits and the decision. Fence that running
// operation again at the native write, including execution after a policy hold.
// A reviewer undo is the current owner's own action, even during a Pause.
const scopes = { 'mango.segments.manage': 'segments:write', 'mango.issues.draft': 'campaigns:write', 'mango.data.import_plan': 'data:import', 'mango.data.import_apply': 'data:import', 'mango.contacts.tag': 'contacts:tag' }

/** For the end of a native batch: a Pause or a withdrawn permission during the call stops its write too. */
export function whileAllowed(db: D1Database, { sql, bindings }: ReturnType<typeof segmentAuthority>) {
  return db.prepare(`SELECT json_extract('[]','$[mango_authority_lost') WHERE NOT (${sql})`).bind(...bindings)
}

export function segmentAuthority(platform: Platform, ctx: ToolContext | UndoContext, business: string, target?: string, tool: keyof typeof scopes = 'mango.segments.manage') {
  const owner = `EXISTS (SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
    JOIN bs_settings bs ON bs.singleton=1 AND json_extract(bs.document,'$.business')=?
    WHERE n.id=? AND n.status='active' AND n.role='owner' AND ${effectiveRole}='owner'`
  const bindings = [business, ctx.person.id]
  if (!ctx.agent) return { sql: owner + ')', bindings }
  const installation = platform.agentInstallation
  const resource = target
    ? "json_extract(d.row,'$.resource.kind')='audience-segment' AND json_extract(d.row,'$.resource.id')=?"
    : "json_extract(d.row,'$.resource') IS NULL"
  return {
    sql: `${owner} AND bs.stopped=0 AND EXISTS (
      SELECT 1 FROM agent_door_audit d JOIN agent_door_agents a ON a.id=d.agent AND a.revoked=0
      JOIN agent_door_state p ON p.id=1 AND p.local_paused=0
      JOIN agent_door_relay m ON m.decision_id=d.id AND m.business=json_extract(p.envelope,'$.business')
      WHERE a.sponsor=n.id AND d.agent=? AND m.business=?
        AND json_extract(d.row,'$.operation_id')=? AND json_extract(d.row,'$.outcome')='running'
        AND json_extract(d.row,'$.sponsor.id')=a.sponsor
        AND json_extract(d.row,'$.tool')=? AND ${resource}
        AND EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value=?)
        AND json_extract(d.row,'$.consent')=?
        AND json_extract(p.envelope,'$.iss')=? AND json_extract(p.envelope,'$.sub')=? AND json_extract(p.envelope,'$.aud')=?
        AND json_extract(p.envelope,'$.document')=json_extract(d.evidence,'$.document')
        AND json_extract(p.envelope,'$.paused')=0 AND json_extract(p.envelope,'$.exp')>unixepoch()
        AND json_extract(p.envelope,'$.revision')=json_extract(d.row,'$.revision')
        AND NOT EXISTS (SELECT 1 FROM json_each(p.envelope,'$.revoked.agents') WHERE value=d.agent)
        AND NOT EXISTS (SELECT 1 FROM json_each(p.envelope,'$.revoked.consents') WHERE value=json_extract(d.row,'$.consent'))
    ))`,
    bindings: [...bindings, ctx.agent.id, business, ctx.operationId, tool, ...(target ? [target] : []),
      scopes[tool], ctx.consent ?? null,
      installation?.issuer ?? null, installation?.id ?? null, installation?.origin ?? null],
  }
}

// Compare both the receipt and the native bytes. Staff may have changed the
// segment without issuing a new agent revision.
export function exactSegment(record: import('./segment-changes').SegmentRecord) {
  const row = record.current!
  return {
    sql: `(${latestSegmentReceipt})=? AND EXISTS (SELECT 1 FROM audience_segments
      WHERE id=? AND created_by=? AND created_at=? AND updated_at=? AND name=? AND inclusion_rule_json=? AND exclusion_rules_json=?)`,
    bindings: [record.id, record.revision, record.id, 'agent:' + record.steward.agent, row.createdAt,
      row.updatedAt, row.name, row.inclusionRuleJson, row.exclusionRulesJson],
  }
}
