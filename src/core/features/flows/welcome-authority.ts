import { admitted, installationValues } from '../lifecycle/schedule-authority'
import { sha256 } from '../lifecycle/digest'
import { savedSenderRevisionGuard } from '../settings/sender-persistence'
import type { Platform } from '@/core/shared/platform'

export const latestWelcome = `SELECT id FROM lifecycle_audit_entries
  WHERE entity_type='setting' AND entity_id='welcome' AND action='welcome.delegation'
  ORDER BY occurred_at DESC,id DESC LIMIT 1`

export async function welcomeValues(platform: Platform) {
  return [...installationValues(platform.agentInstallation),platform.config.mailProvider ?? null,await sha256(platform.config.mailProviderApiKey)]
}

export const nodesValid = (flow: 'welcome' | 'customer_flow') => `NOT EXISTS (
  SELECT 1 FROM ${flow}_nodes sibling JOIN campaign_revisions v ON v.id=sibling.revision_id
    JOIN campaigns c ON c.id=v.campaign_id
  WHERE sibling.flow_id=w.revision_id AND
    (v.state<>'approved' OR c.active_revision_id<>v.id OR c.state NOT IN ('scheduled','dispatching')
      OR NOT (${savedSenderRevisionGuard('v')}))
)`
export const validNodes = nodesValid('welcome')

// What the Business decided for this exact activation, including its review.
export const decided = `(json_extract(d.row,'$.decision')='autonomous'
      OR (json_extract(d.row,'$.decision')='approval' AND json_array_length(d.row,'$.approval.by')>0)
      OR (json_extract(d.row,'$.decision')='review' AND EXISTS (
        SELECT 1 FROM agent_door_reviews v WHERE v.id=json_extract(d.row,'$.review.id')
          AND json_extract(v.saved,'$.decision_id')=d.id AND v.state='reviewed')))`

// The decision here is a Business decision for a particular saved flow. An
// expiring call credential never becomes a background service credential.
export const liveWelcome = `EXISTS (SELECT 1 FROM agent_door_audit d
  JOIN lifecycle_audit_entries choice ON choice.id=w.delegation_id AND choice.id=(${latestWelcome})
  JOIN welcome_binding b ON b.delegation_id=choice.id
  ${admitted('done', 'activate')}
    AND ((json_extract(choice.detail_json,'$.provider')=? AND b.provider_credential_digest=?)
    AND (d.id=w.decision_id AND json_extract(d.row,'$.resource.id')=w.revision_id
      AND json_extract(choice.detail_json,'$.business')=membership.business
      AND w.state='live' AND w.ends_at>unixepoch()*1000)
    AND (w.open_generation=COALESCE((SELECT generation FROM open_tracking_settings WHERE id=1),0)
      AND COALESCE((SELECT attempts FROM welcome_usage WHERE utc_day=unixepoch()/86400),0)<w.daily_attempts)
    AND ${decided})
)`

export const welcomeHandoff = `EXISTS (
  SELECT 1 FROM welcome_nodes node JOIN welcome_runs w ON w.revision_id=node.flow_id
  WHERE node.revision_id=recipient_steps.revision_id AND recipient_steps.attempt_count<6
    AND recipient_steps.scheduled_at IS NOT NULL
    AND EXISTS (SELECT 1 FROM campaign_revision_candidates original
      JOIN contact_email_addresses address ON address.contact_id=original.contact_id
      JOIN contacts ct ON ct.id=address.contact_id
      WHERE original.revision_id=node.revision_id AND original.contact_id=recipient_steps.contact_id
        AND original.contact_identity_key=recipient_steps.contact_identity_key
        AND address.email=recipient_steps.destination AND address.channel_status='subscribed'
        AND address.channel_status_at=original.matched_at AND ct.email_status_at=original.matched_at)
    AND node.position-1=(SELECT count(*) FROM welcome_nodes earlier
      JOIN campaign_steps s ON s.revision_id=earlier.revision_id
      JOIN recipient_steps prior ON prior.revision_id=earlier.revision_id AND prior.step_id=s.id
      WHERE earlier.flow_id=node.flow_id AND earlier.position<node.position
        AND prior.contact_identity_key=recipient_steps.contact_identity_key
        AND prior.contact_id=recipient_steps.contact_id AND prior.destination=recipient_steps.destination
        AND prior.transport_disposition IN ('accepted','delivered'))
    AND ${validNodes}
    AND ${liveWelcome}
)`

export async function welcomeHold(platform: Platform, revisionId: string) {
  return platform.database.$client.prepare(`SELECT av.campaign_id campaignId,
    (${validNodes} AND ${liveWelcome}) allowed
    FROM welcome_nodes node JOIN welcome_runs w ON w.revision_id=node.flow_id
    JOIN campaign_revisions av ON av.id=node.revision_id
    WHERE node.revision_id=?`).bind(...await welcomeValues(platform),revisionId)
    .first<{campaignId:string; allowed:number}>()
}

// Control a running version only with the same Business, agent, sponsor
// and outstanding consent. A fresh policy may still stop an older run.
export const sameManager = `EXISTS (
  SELECT 1 FROM agent_door_audit original JOIN agent_door_relay prior ON prior.decision_id=original.id
  WHERE original.id=w.decision_id AND original.agent=d.agent AND prior.business=membership.business
    AND json_extract(original.row,'$.sponsor.id')=a.sponsor
    AND json_extract(original.row,'$.consent')=json_extract(d.row,'$.consent')
    AND json_extract(original.row,'$.resource.id')=w.revision_id
    AND json_extract(original.row,'$.outcome')='done')`
