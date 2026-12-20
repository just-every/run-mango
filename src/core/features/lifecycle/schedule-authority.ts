import { effectiveRole } from '../auth/product-roles'
import { approvalPolicyEnabled } from '../auth/campaign-approval-policy'
import { savedSenderRevisionGuard } from '../settings/sender-persistence'
import type { Platform } from '@/core/shared/platform'

/** The door decides and reserves the entire send once, including the external
 * recipient limit. Never charge that limit again per Queue attempt. Both native
 * writes require the exact decision and a still-live Business and sponsor. A
 * policy renewal may extend expiry, but a different decision needs fresh work. */
function admitted(phase: 'running' | 'done', action: 'schedule' | 'cancel' = 'schedule') {
  return `JOIN agent_door_agents a ON a.id=d.agent AND a.revoked=0
    JOIN agent_door_state pol ON pol.id=1 AND pol.local_paused=0
    JOIN agent_door_relay membership ON membership.decision_id=d.id
    JOIN bs_settings bs ON bs.singleton=1 AND bs.stopped=0
    JOIN oa_operators n ON n.id=a.sponsor
    LEFT JOIN operator_product_roles r ON r.operator_id=n.id
    WHERE (n.role='owner' AND n.status='active' AND ${effectiveRole}='owner'
      ${action === 'schedule' ? `AND NOT ${approvalPolicyEnabled}` : ''})
      AND (json_extract(d.row,'$.sponsor.id')=a.sponsor
      AND json_extract(d.row,'$.tool')='mango.issues.${action}'
      AND json_extract(d.row,'$.outcome')='${phase}'
      AND json_extract(d.row,'$.resource.kind')='campaign-revision'
      AND EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value='campaigns:${action === 'schedule' ? 'send' : 'cancel'}')
      AND json_extract(d.row,'$.consent') IS NOT NULL)
      AND (json_extract(pol.envelope,'$.business')=membership.business
      AND json_extract(bs.document,'$.business')=membership.business
      AND json_extract(pol.envelope,'$.iss')=? AND json_extract(pol.envelope,'$.sub')=?
      AND json_extract(pol.envelope,'$.aud')=?)
      AND (json_extract(pol.envelope,'$.paused')=0 AND json_extract(pol.envelope,'$.exp')>unixepoch()
      AND json_extract(pol.envelope,'$.revision')=json_extract(d.row,'$.revision')
      AND json_extract(pol.envelope,'$.document')=json_extract(d.evidence,'$.document')
      ${action === 'schedule' ? "AND json_extract(pol.envelope,'$.document.spend.caps') IS NULL" : ''})
      AND NOT EXISTS (SELECT 1 FROM json_each(pol.envelope,'$.revoked.agents') WHERE value=d.agent)
      AND NOT EXISTS (SELECT 1 FROM json_each(pol.envelope,'$.revoked.consents') WHERE value=json_extract(d.row,'$.consent'))`
}

// Use the campaign's active revision inside the admission subquery.
export const scheduleGuard = `c.state='draft' AND c.active_revision_id=r.id AND c.proposal_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM newsletter_sponsorships WHERE campaign_id=c.id)
  AND r.draft_audience_id=? AND ${savedSenderRevisionGuard('r')}
  AND EXISTS (SELECT 1 FROM agent_door_audit d ${admitted('running')}
    AND d.id=? AND d.agent=? AND a.sponsor=? AND json_extract(d.row,'$.resource.id')=c.active_revision_id)`

// The nullable human approver is intentional. An operator's sender check
// cannot turn an agent's send into an independently authorized operator send.
export const scheduledAgentGuard = `EXISTS (
  SELECT 1 FROM campaign_approval_requests ar
  JOIN agent_door_audit d ON d.id=substr(ar.idempotency_key,length('agent-schedule:')+1)
  ${admitted('done')}
    AND ar.campaign_id=av.campaign_id AND ar.revision_id=av.id AND ar.operator_id=a.sponsor
    AND ar.idempotency_key='agent-schedule:' || d.id
    AND json_extract(d.row,'$.resource.id')=av.id
    AND (json_extract(d.row,'$.decision')='autonomous'
      OR (json_extract(d.row,'$.decision')='approval' AND json_array_length(d.row,'$.approval.by')>0)
      OR (json_extract(d.row,'$.decision')='review' AND EXISTS (
        SELECT 1 FROM agent_door_reviews v WHERE v.id=json_extract(d.row,'$.review.id')
          AND v.state='reviewed' AND json_extract(v.saved,'$.decision_id')=d.id)))
)`

export function installationValues(installation: Platform['agentInstallation']) {
  return [installation?.issuer ?? null, installation?.id ?? null, installation?.origin ?? null]
}

/** Give operators a visible hold before preparing any requests. Repeat the
 * check in the final handoff UPDATE to close races during preparation. */
export async function scheduledAgent(platform: Platform, revisionId: string) {
  return platform.database.$client.prepare(`SELECT av.campaign_id campaignId, ${scheduledAgentGuard} allowed
    FROM campaign_revisions av WHERE av.id=? AND av.state='approved' AND av.approved_by_operator_id IS NULL
      AND EXISTS (SELECT 1 FROM campaign_approval_requests a
        WHERE a.campaign_id=av.campaign_id AND a.revision_id=av.id AND a.idempotency_key GLOB 'agent-schedule:*')`)
    .bind(...installationValues(platform.agentInstallation), revisionId).first<{campaignId:string; allowed:number}>()
}

// Cancellation has its own live decision. Match the original schedule to
// the same Business, sponsor, agent and revision even after a policy change.
export type AgentCancellation = {
  revisionId: string
  sponsor: string
  operationId: string
  installation: Platform['agentInstallation']
}

export const cancellationGuard = `AND EXISTS (
  SELECT 1 FROM agent_door_audit d ${admitted('running', 'cancel')}
    AND d.agent=? AND a.sponsor=? AND json_extract(d.row,'$.operation_id')=?
    AND json_extract(d.row,'$.resource.id')=campaigns.active_revision_id
    AND EXISTS (
      SELECT 1 FROM campaign_approval_requests ar
      JOIN agent_door_audit original ON ar.idempotency_key='agent-schedule:' || original.id
      JOIN agent_door_relay prior ON prior.decision_id=original.id
      WHERE ar.campaign_id=campaigns.id AND ar.revision_id=campaigns.active_revision_id
        AND ar.operator_id=a.sponsor AND original.agent=d.agent AND prior.business=membership.business
        AND json_extract(original.row,'$.tool')='mango.issues.schedule'
        AND json_extract(original.row,'$.outcome')='done'
        AND json_extract(original.row,'$.resource.id')=ar.revision_id
    )
)`
