import type { Platform } from '@/core/shared/platform'
import { ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { effectiveRole } from '../auth/product-roles'
import { requireListRead } from './list-knowledge'
import { segmentAuthority, segmentInstallation } from './segment-authority'

type Write = 'mango.data.import_plan' | 'mango.data.import_apply'

// Standalone owners already give their own worker subscriber read and write access.
// A Business installation always uses its separate grant and signed decision.
export const importScope = (platform: Platform) => platform.agentInstallation ? 'data:import' : 'subscribers:write'

export async function importAuthority(platform: Platform, ctx: ToolContext, tool: Write | null) {
  if (platform.agentInstallation) {
    const paired = await segmentInstallation(platform)
    if (!paired) throw new ToolRefusal('unauthenticated', 'This installation is not connected to its business yet.')
    return segmentAuthority(platform, tool ? ctx : { ...ctx, agent: null } as never, paired.business, undefined, tool ?? undefined)
  }
  requireListRead(ctx, 'Importing a list')
  const scope = importScope(platform)
  if (ctx.door !== 'mcp' || ctx.consent || !ctx.agent.id.startsWith('own:') || ctx.clientId !== 'own-key:' + ctx.agent.id.slice(4) || !ctx.scopes.includes(scope))
    throw new ToolRefusal('insufficient_scope', 'Only the owner’s Look and work agent can import here.')

  // The same live work grant, sponsor, access version and local policy must hold for
  // every page. A read has no mutation to bind to a running decision.
  const decision = tool ? `AND EXISTS (
    SELECT 1 FROM agent_door_audit d WHERE d.agent=a.id
      AND json_extract(d.row,'$.operation_id')=? AND json_extract(d.row,'$.tool')=?
      AND json_extract(d.row,'$.outcome')='running' AND json_extract(d.row,'$.sponsor.id')=a.sponsor
      AND json_extract(d.row,'$.client_id')='own-key:'||g.id
      AND json_extract(d.row,'$.revision')=p.local_revision
      AND EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value=?))` : ''
  return {
    sql: `EXISTS (SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
      JOIN agent_door_agents a ON a.sponsor=n.id AND a.revoked=0
      JOIN agent_door_installer_grants g ON g.agent=a.id AND g.sponsor=n.id
      JOIN agent_door_state p ON p.id=1 AND p.local_paused=0 AND p.envelope IS NULL
      WHERE n.id=? AND n.status='active' AND n.role='owner' AND ${effectiveRole}='owner'
        AND a.id=? AND a.id='own:'||g.id AND g.job='work' AND g.revoked_at IS NULL
        AND g.expires_at>unixepoch('subsec')*1000
        AND g.kid=CAST(n.version AS TEXT)||COALESCE(':'||r.role||':'||r.updated_at,'')
        AND EXISTS(SELECT 1 FROM json_each(g.scopes) WHERE value=?)
        AND EXISTS(SELECT 1 FROM json_each(g.scopes) WHERE value='subscribers:read')
        ${decision})`,
    bindings: [ctx.person.id, ctx.agent.id, scope, ...(tool ? [ctx.operationId, tool, scope] : [])],
  }
}
