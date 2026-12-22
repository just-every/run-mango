import type { Platform } from '@/core/shared/platform'
import { admitted } from '../lifecycle/schedule-authority'
import { decided, nodesValid, welcomeValues } from './welcome-authority'

export const validCustomerNodes = nodesValid('customer_flow')
export const usedToday = (reason: string) => `COALESCE((SELECT attempts FROM customer_flow_usage
  WHERE reason_id=${reason} AND utc_day=unixepoch()/86400),0)`

// The same live Business decision a welcome needs, resting on the owner's
// recorded reason instead of the welcome delegation. Binds welcomeValues.
export const liveCustomer = `EXISTS (SELECT 1 FROM agent_door_audit d
  JOIN customer_reasons reason ON reason.id=w.reason_id
  ${admitted('done', 'activate')}
    AND ((reason.provider=? AND reason.provider_credential_digest=? AND reason.withdrawn_at IS NULL)
    AND (d.id=w.decision_id AND json_extract(d.row,'$.resource.id')=w.revision_id
      AND reason.business=membership.business
      AND w.state='live' AND w.ends_at>unixepoch()*1000)
    AND (w.open_generation=COALESCE((SELECT generation FROM open_tracking_settings WHERE id=1),0)
      AND ${usedToday('w.reason_id')}<json_extract(reason.limits_json,'$.dailyAttempts'))
    AND ${decided})
)`

// An opt-out can land between the last read and this write. A service
// message passes only one that is older than the event or date it is about.
// customerHandoff binds that instant twice, then welcomeValues.
const open = (status: string, at: string) => `(${status}<>'suppressed' AND (${status}<>'unsubscribed'
  OR (why.kind='service' AND COALESCE(${at},0)<?)))`
export const customerHandoff = `EXISTS (
  SELECT 1 FROM customer_flow_nodes node JOIN customer_flow_runs w ON w.revision_id=node.flow_id
  JOIN customer_reasons why ON why.id=w.reason_id
  WHERE node.revision_id=recipient_steps.revision_id AND recipient_steps.attempt_count<6
    AND EXISTS (SELECT 1 FROM campaign_revision_candidates original
      JOIN contact_email_addresses address ON address.contact_id=original.contact_id
      JOIN contacts ct ON ct.id=address.contact_id
      WHERE original.revision_id=node.revision_id AND original.contact_id=recipient_steps.contact_id
        AND original.contact_identity_key=recipient_steps.contact_identity_key
        AND address.email=recipient_steps.destination AND ct.merge_lock IS NULL
        AND ${open('address.channel_status', 'address.channel_status_at')}
        AND ${open('ct.email_status', 'ct.email_status_at')})
    AND node.position-1=(SELECT count(*) FROM customer_flow_nodes earlier
      JOIN recipient_steps prior ON prior.revision_id=earlier.revision_id
      WHERE earlier.flow_id=node.flow_id AND earlier.position<node.position
        AND prior.contact_identity_key=recipient_steps.contact_identity_key
        AND prior.transport_disposition IN ('accepted','delivered'))
    AND ${validCustomerNodes}
    AND ${liveCustomer}
)`

export async function customerHold(platform: Platform, revisionId: string) {
  return platform.database.$client.prepare(`SELECT av.campaign_id campaignId,
    (${validCustomerNodes} AND ${liveCustomer}) allowed
    FROM customer_flow_nodes node JOIN customer_flow_runs w ON w.revision_id=node.flow_id
    JOIN campaign_revisions av ON av.id=node.revision_id
    WHERE node.revision_id=?`).bind(...await welcomeValues(platform), revisionId)
    .first<{ campaignId: string; allowed: number }>()
}
