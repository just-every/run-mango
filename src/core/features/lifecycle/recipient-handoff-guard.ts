import { subscriptionEnded } from './newsletter-copy';
import { emailFrequencyConflict } from './marketing-history';
import {welcomeHandoff} from '../flows/welcome-authority';
import {customerHandoff} from '../flows/customer-authority';
import {savedSenderRevisionGuard} from '@/core/features/settings/sender-persistence';
import {approvalAuthorityGuard} from '@/core/features/sender-verification/approval-authority';
import {providerHoldGuard} from './provider-holds';
import {reputationGuard} from './reputation-guard';
import {scheduledAgentGuard} from './schedule-authority';

// SQLite parses a flat AND chain as a left-deep tree. The final handoff embeds
// the complete historical approval proof, so balance its surrounding predicates
// to stay within D1's expression-depth limit without moving any read outside
// the atomic UPDATE. Preserve predicate order, including positional bindings.
function all(predicates: string[]): string {
  if (predicates.length === 1) return `(${predicates[0]})`;
  const middle = Math.floor(predicates.length / 2);
  return `(${all(predicates.slice(0, middle))} AND ${all(predicates.slice(middle))})`;
}

export function recipientHandoffGuard(senderGuard: string, provider: string, reputationSince: number) {
  const emailAuthority = all([
    'outbound_request_json = ?',
    `NOT ${subscriptionEnded('recipient_steps')}`,
    senderGuard,
    approvalAuthorityGuard('recipient_steps.campaign_id', 'recipient_steps.revision_id'),
    "json_extract(outbound_request_json, '$.recipientStepId') = id",
    "json_extract(outbound_request_json, '$.idempotencyKey') = idempotency_key",
    "json_extract(outbound_request_json, '$.to') = destination",
    `EXISTS (SELECT 1 FROM campaign_revision_candidates fc
      WHERE fc.revision_id = recipient_steps.revision_id
        AND fc.contact_id = recipient_steps.contact_id
        AND fc.contact_identity_key = recipient_steps.contact_identity_key)`,
    `EXISTS (SELECT 1 FROM campaign_revisions av WHERE av.id = recipient_steps.revision_id
      AND ${savedSenderRevisionGuard('av')}
      AND (av.approved_by_operator_id IS NOT NULL OR ${scheduledAgentGuard}
        OR EXISTS (SELECT 1 FROM welcome_nodes WHERE revision_id=av.id)
        OR EXISTS (SELECT 1 FROM customer_flow_nodes WHERE revision_id=av.id))
      AND COALESCE(json_extract(outbound_request_json, '$.content.from.name') || ' <' ||
        json_extract(outbound_request_json, '$.content.from.email') || '>',
        json_extract(outbound_request_json, '$.sender')) = av.sender_name || ' <' || av.from_email || '>')`,
  ]);
  return all([
    'id = ?',
    'lease_token = ?',
    "transport_disposition = 'queued'",
    'lease_expires_at > ?',
    'send_by_at > ?',
    // Two jobs can both pass the last read. Serialize the decision with
    // the write that makes this attempt visible to every other email.
    `channel <> 'email' OR NOT EXISTS (SELECT 1 FROM recipient_steps history
      WHERE history.contact_id=recipient_steps.contact_id AND ${emailFrequencyConflict})`,
    `channel <> 'email' OR ${emailAuthority}`,
    // A welcome always needs its current flow decision in addition to the
    // historical approval. Keep this branch shallow enough for D1.
    `NOT EXISTS (SELECT 1 FROM welcome_nodes WHERE revision_id=recipient_steps.revision_id)
      OR ${welcomeHandoff}`,
    `NOT EXISTS (SELECT 1 FROM customer_flow_nodes WHERE revision_id=recipient_steps.revision_id)
      OR ${customerHandoff}`,
    'EXISTS(SELECT 1 FROM audience_source_authority WHERE id=1 AND generation=?)',
    `NOT EXISTS(SELECT 1 FROM provider_fact_inbox b WHERE
      ((recipient_steps.channel='email' AND b.provider IN ('resend','sendgrid')) OR (recipient_steps.channel='sms' AND b.provider='mobile-message'))
      AND (json_extract(b.detail_json,'$.destination')=recipient_steps.destination OR json_extract(b.detail_json,'$.destinationHash')=?)
      AND (b.kind IN ('complained','suppressed') OR (b.kind='bounced' AND json_extract(b.detail_json,'$.hard')=1)))`,
    // A customer message rests on the owner's recorded reason, so its own
    // guard above reads the opt-out instead of a newsletter subscription.
    // An address the reader has just left no longer takes the newsletter.
    `EXISTS (SELECT 1 FROM contacts ct WHERE ct.id=recipient_steps.contact_id AND ct.merge_lock IS NULL
      AND (EXISTS (SELECT 1 FROM customer_flow_nodes WHERE revision_id=recipient_steps.revision_id) OR ((CASE WHEN channel='email' THEN ct.email_status ELSE ct.sms_status END)='subscribed'
        AND NOT EXISTS (SELECT 1 FROM contact_email_addresses left_behind WHERE channel='email' AND left_behind.contact_id=ct.id
          AND left_behind.email=recipient_steps.destination AND left_behind.channel_status<>'subscribed'))))`,
    "NOT EXISTS(SELECT 1 FROM provider_outages o WHERE o.channel=recipient_steps.channel AND o.state='paused')",
    `EXISTS(SELECT 1 FROM campaign_revisions pv WHERE pv.id=recipient_steps.revision_id
      AND ${providerHoldGuard(provider, 'pv', 'recipient_steps.channel')}
      AND (recipient_steps.channel<>'email' OR ${reputationGuard('pv', reputationSince)}))`,
    `EXISTS (SELECT 1 FROM campaigns c WHERE c.id = recipient_steps.campaign_id
      AND c.active_revision_id = recipient_steps.revision_id AND c.state = 'dispatching')`,
  ]);
}
