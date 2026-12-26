import {recipientHandoffGuard} from './recipient-handoff-guard';
import {installationValues} from './schedule-authority';
import {flowMessage,flowRunning,welcomeWindowMs} from './flow-revisions';
import {samePersonGotCopy} from './marketing-history';
import type {Platform} from '@/core/shared/platform';
import { leaseGuard, leaseValues, associationStatement } from '@/core/features/sender-verification/repository';
import type { SenderLease } from '@/core/features/sender-verification/types';
import type { Database } from '@/core/platform/db/client';
import { ulid } from '@/core/shared/ids';

import type { CampaignRevisionSnapshot, Channel, DispatchExclusion, FrozenCandidate, ProviderFact } from './types';

type Row = Record<string, unknown>;

function timestamp(value: unknown) {
  return new Date(Number(value));
}

function bool(value: unknown) {
  return Number(value) === 1;
}

function revisionFromRow(row: Row) {
  return {
    id: String(row.id),
    campaignId: String(row.campaign_id),
    state: String(row.state),
    version: Number(row.version),
    name: String(row.name),
    audienceRule: String(row.audience_rule),
    dormancyPolicyJson: String(row.dormancy_policy_json),
    inclusionRuleJson: String(row.inclusion_rule_json),
    exclusionRulesJson: String(row.exclusion_rules_json),
    sourceTypesJson: String(row.source_types_json),
    emailSubject: String(row.email_subject),
    emailBody: String(row.email_body),
    emailText: String(row.email_text),
    preheader: String(row.preheader),
    smsBody: String(row.sms_body),
    senderName: String(row.sender_name),
    fromEmail: String(row.from_email),
    replyToEmail: String(row.reply_to_email),
    smsSender: String(row.sms_sender),
    physicalAddress: String(row.physical_address),
    messageCategory: String(row.message_category),
    ...(row.utm_policy_json==null?{}:{utmPolicyJson:String(row.utm_policy_json)}),
    trackingEnabled: bool(row.tracking_enabled),
    updatedAt: timestamp(row.updated_at),
  };
}

function recipientFromRow(row: Row) {
  return {
    id: String(row.id),
    campaignId: String(row.campaign_id),
    revisionId: String(row.revision_id),
    stepId: String(row.step_id),
    contactId: String(row.contact_id),
    contactIdentityKey: String(row.contact_identity_key),
    channel: String(row.channel) as Channel,
    destination: String(row.destination),
    idempotencyKey: String(row.idempotency_key),
    transportDisposition: String(row.transport_disposition),
    provider: row.provider == null ? undefined : String(row.provider),
    providerCredentialDigest:row.provider_credential_digest==null?undefined:String(row.provider_credential_digest),
    providerMessageId: row.provider_message_id == null ? undefined : String(row.provider_message_id),
    attemptCount: Number(row.attempt_count),
    firstAttemptAt:row.first_attempt_at==null?undefined:timestamp(row.first_attempt_at),
    sendByAt: timestamp(row.send_by_at),
    reconcileUntil: row.reconcile_until == null ? undefined : timestamp(row.reconcile_until),
    reconcileCursor: row.reconcile_cursor == null ? undefined : String(row.reconcile_cursor),
    handoffStartedAt: row.handoff_started_at == null ? undefined : timestamp(row.handoff_started_at),
    outboundRequestJson: row.outbound_request_json == null ? undefined : String(row.outbound_request_json),
    leaseToken: row.lease_token == null ? undefined : String(row.lease_token),
  };
}

export type ApprovalCheck = {
  kind: string;
  status: 'passed' | 'blocked' | 'advisory';
  detail: string;
  blocking: boolean;
};

// Remainder recipients also need a committed decision if their next-attempt time
// has arrived. Test recipients and pre-existing campaigns use the normal gate.
const subjectTestReady = `(
  subject_test_variant IS NOT NULL OR NOT EXISTS (
    SELECT 1 FROM campaign_revisions v
    WHERE v.id = recipient_steps.revision_id AND v.subject_test_ends_at IS NOT NULL
  ) OR EXISTS (
    SELECT 1 FROM step_dispatches d WHERE d.step_id = recipient_steps.step_id AND d.revision_id = recipient_steps.revision_id
      AND d.subject_test_result_json IS NOT NULL
  )
)`;

// A definite refusal clears the attempt fence. A remaining fence or receipt
// on a legacy queued row needs reconciliation, never cancellation credit.
const noReceipt = `provider_message_id IS NULL AND provider_accepted_at IS NULL AND handed_off_at IS NULL
  AND sending_accepted_at IS NULL AND delivered_at IS NULL AND bounced_at IS NULL`;
const noHandoff = `handoff_started_at IS NULL AND ${noReceipt}`;

export const settleCancelledRecipients = `UPDATE recipient_steps SET
  transport_disposition=CASE WHEN ${noHandoff} THEN 'skipped' ELSE 'handoff-unknown' END,
  skip_reason=CASE WHEN ${noHandoff} THEN 'campaign-cancelled' END,
  terminal_at=CASE WHEN ${noHandoff} THEN ? END,
  next_attempt_at=NULL, lease_token=NULL, lease_expires_at=NULL, updated_at=?
  WHERE transport_disposition='queued' AND EXISTS (
    SELECT 1 FROM campaigns c WHERE c.id=recipient_steps.campaign_id
      AND c.active_revision_id=recipient_steps.revision_id AND c.state='cancelled'
  )`;

export function createRecipientLifecycleRepository(database: Database) {
  const client = database.$client;

  // The lease-guarded write and cancellation check commit together. If
  // cancellation commits second, its own batch consumes the queued row.
  async function settleRetry(id: string, now: Date, update: D1PreparedStatement) {
    const [written, cancelled] = await client.batch([
      update,
      client.prepare(`${settleCancelledRecipients} AND id=? AND changes()=1`).bind(now.getTime(), now.getTime(), id),
    ]);
    return written.meta.changes === 1 && cancelled.meta.changes === 0;
  }

  return {
    async beginStep(stepId: string, revisionId: string, now: Date, estimatedCompletionAt: Date) {
      const result = await client.prepare(
        `INSERT INTO step_dispatches
         (step_id, revision_id, state, started_at, estimated_completion_at, created_at, updated_at)
         SELECT ?, ?, 'dispatching', ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM campaign_steps s JOIN campaigns c ON c.active_revision_id = s.revision_id
           WHERE s.id = ? AND s.revision_id = ? AND c.state IN ('scheduled', 'dispatching')
             AND COALESCE(s.dispatch_at,s.scheduled_at) <= ? AND COALESCE(s.dispatch_until,s.send_by_at) > ?
         )
         ON CONFLICT(step_id) DO NOTHING`,
      ).bind(stepId, revisionId, now.getTime(), estimatedCompletionAt.getTime(), now.getTime(), now.getTime(), stepId, revisionId, now.getTime(), now.getTime()).run();
      if (result.meta.changes) {
        await client.prepare(
          `UPDATE campaigns SET state = 'dispatching', updated_at = ?
           WHERE active_revision_id = ? AND state = 'scheduled'`,
        ).bind(now.getTime(), revisionId).run();
      }
      if (result.meta.changes === 1) return true;
      const existing = await client.prepare(
        `SELECT d.state FROM step_dispatches d JOIN campaigns c ON c.active_revision_id=d.revision_id
         WHERE d.step_id = ? AND d.revision_id = ? AND c.state IN ('scheduled','dispatching')`,
      ).bind(stepId, revisionId).first<{ state: string }>();
      return existing?.state === 'dispatching';
    },

    async completeStep(stepId: string, now: Date) {
      const pending = await client.prepare(
        `SELECT COUNT(*) count FROM recipient_steps WHERE step_id = ?
         AND transport_disposition IN ('queued', 'handoff-unknown')`,
      ).bind(stepId).first<{ count: number }>();
      if (Number(pending?.count ?? 0) > 0) return false;
      await client.prepare(
        `UPDATE step_dispatches SET state = 'completed', completed_at = ?, estimated_completion_at=NULL, updated_at = ? WHERE step_id = ?
          AND NOT ${flowRunning('step_dispatches.revision_id')}`,
      ).bind(now.getTime(), now.getTime(), stepId).run();
      return true;
    },

    async expireDueRecipients(now:Date) {
      await client.batch([
        // Repair retries stranded by older Workers before deadline expiry.
        client.prepare(settleCancelledRecipients).bind(now.getTime(), now.getTime()),
        // A reader who left before the original deadline missed no letter for lack of time.
        client.prepare(`UPDATE recipient_steps SET transport_disposition='skipped',
          skip_reason=CASE WHEN channel='email' AND EXISTS (SELECT 1 FROM contacts c WHERE c.id=recipient_steps.contact_id
            AND c.email_status<>'subscribed' AND c.email_status_at<=recipient_steps.send_by_at)
            AND NOT ${flowMessage('recipient_steps.revision_id')} THEN 'channel-not-subscribed' ELSE 'send-window-expired' END,
          terminal_at=?,next_attempt_at=NULL,lease_token=NULL,lease_expires_at=NULL,updated_at=?
          WHERE transport_disposition='queued' AND send_by_at<=?`).bind(now.getTime(),now.getTime(),now.getTime()),
        client.prepare(`UPDATE step_dispatches SET state='completed',completed_at=?,estimated_completion_at=NULL,updated_at=?
          WHERE state='dispatching' AND NOT ${flowRunning('step_dispatches.revision_id')}
            AND NOT EXISTS(SELECT 1 FROM recipient_steps r WHERE r.step_id=step_dispatches.step_id
            AND r.transport_disposition IN ('queued','handoff-unknown'))`).bind(now.getTime(),now.getTime()),
      ]);
    },

    async listDueSteps(now: Date) {
      const rows = await client.prepare(
        `SELECT s.id, s.revision_id, s.channel, c.id campaign_id,
           s.channel IN (SELECT channel FROM provider_outages WHERE state='paused') AS provider_paused,
           COALESCE(s.dispatch_at,s.scheduled_at) AS scheduled_at, COALESCE(s.dispatch_until,s.send_by_at) AS send_by_at
         FROM campaign_steps s
         JOIN campaigns c ON c.active_revision_id = s.revision_id
         WHERE c.state IN ('scheduled', 'dispatching') AND COALESCE(s.dispatch_at,s.scheduled_at) <= ? AND COALESCE(s.dispatch_until,s.send_by_at) > ?
           AND (
             NOT EXISTS (SELECT 1 FROM step_dispatches d WHERE d.step_id = s.id)
             OR EXISTS (
               SELECT 1 FROM step_dispatches d JOIN recipient_steps r ON r.step_id = d.step_id
               WHERE d.step_id = s.id AND d.state = 'dispatching' AND r.transport_disposition = 'queued'
                 AND MAX(COALESCE(r.next_attempt_at,0),COALESCE(r.scheduled_at,0)) <= ?
             )
           )
         ORDER BY provider_paused, COALESCE(s.dispatch_at,s.scheduled_at), s.id`,
      ).bind(now.getTime(), now.getTime(), now.getTime()).all<Row>();
      return rows.results.map((row) => ({
        id: String(row.id), revisionId: String(row.revision_id), campaignId: String(row.campaign_id),
        providerPaused: bool(row.provider_paused),
        channel: String(row.channel) as Channel, scheduledAt: timestamp(row.scheduled_at), sendByAt: timestamp(row.send_by_at),
      }));
    },

    async listDueRecipientIds(stepId: string, now: Date, limit: number) {
      const rows = await client.prepare(
        `SELECT id FROM recipient_steps
         WHERE step_id = ? AND transport_disposition = 'queued' AND send_by_at > ?
           AND MAX(COALESCE(next_attempt_at,0),COALESCE(scheduled_at,0)) <= ?
           AND ${subjectTestReady}
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
         ORDER BY scheduled_at, created_at LIMIT ?`,
      ).bind(stepId, now.getTime(), now.getTime(), now.getTime(), limit).all<{ id: string }>();
      return rows.results.map((row) => row.id);
    },

    async claimRecipient(id: string, now: Date, leaseMs = 60_000) {
      const leaseToken = crypto.randomUUID();
      const row = await client.prepare(
        `UPDATE recipient_steps SET lease_token = ?, lease_expires_at = ?, updated_at = ?
         WHERE id = ? AND transport_disposition = 'queued' AND send_by_at > ?
           AND EXISTS(SELECT 1 FROM campaigns c WHERE c.id=recipient_steps.campaign_id
             AND c.active_revision_id=recipient_steps.revision_id AND c.state='dispatching')
           AND MAX(COALESCE(next_attempt_at,0),COALESCE(scheduled_at,0)) <= ?
           AND ${subjectTestReady}
           AND (lease_expires_at IS NULL OR lease_expires_at <= ?)
         RETURNING *`,
      ).bind(leaseToken, now.getTime() + leaseMs, now.getTime(), id, now.getTime(), now.getTime(), now.getTime()).first<Row>();
      return row ? recipientFromRow(row) : undefined;
    },

    async getDeliveryEnvelope(recipientStepId: string) {
      const [row, links] = await Promise.all([
        client.prepare(
          `SELECT r.*, v.name,
             CASE WHEN v.subject_test_json IS NULL AND v.subject_test_ends_at IS NULL AND r.subject_test_variant IS NULL
               THEN v.email_subject ELSE json_extract(v.subject_test_json, '$.subjects[' ||
                 COALESCE(r.subject_test_variant, json_extract(d.subject_test_result_json, '$.variant')) || ']')
             END email_subject,
             v.email_body, v.email_text, v.preheader, v.sms_body,
             v.sender_name, v.message_category, v.from_email, v.reply_to_email, v.sms_sender, v.physical_address,
             v.dormancy_policy_json, v.utm_policy_json, v.tracking_enabled, v.preference_link_enabled, v.source_types_json, v.inclusion_rule_json, v.exclusion_rules_json, s.timezone, sponsor.id AS sponsorship_id
           FROM recipient_steps r
           JOIN campaign_revisions v ON v.id = r.revision_id
           JOIN campaign_steps s ON s.id = r.step_id
           LEFT JOIN step_dispatches d ON d.step_id = s.id AND d.revision_id = r.revision_id
           LEFT JOIN newsletter_sponsorships sponsor ON sponsor.campaign_id = r.campaign_id
           WHERE r.id = ?`,
        ).bind(recipientStepId).first<Row>(),
        client.prepare(
          `SELECT l.* FROM campaign_revision_links l
           JOIN recipient_steps r ON r.revision_id = l.revision_id WHERE r.id = ? ORDER BY l.sequence`,
        ).bind(recipientStepId).all<Row>(),
      ]);
      if (!row) return undefined;
      if (typeof row.email_subject !== 'string') throw new Error('The approved subject line is unavailable for this recipient.');
      return {
        recipient: recipientFromRow(row),
        timezone: String(row.timezone),
        sponsorshipId: row.sponsorship_id == null ? undefined : String(row.sponsorship_id),
        sourceTypes: JSON.parse(String(row.source_types_json || '[]')) as string[],
        dormancyPolicyJson: String(row.dormancy_policy_json),
        inclusionRuleJson: String(row.inclusion_rule_json),
        exclusionRulesJson: String(row.exclusion_rules_json),
        revision: {
          id:String(row.revision_id), ...(row.utm_policy_json==null?{}:{utmPolicyJson:String(row.utm_policy_json)}),
          name: String(row.name), emailSubject: row.email_subject, emailBody: String(row.email_body),
          emailText: String(row.email_text), preheader: String(row.preheader), smsBody: String(row.sms_body),
          senderName: String(row.sender_name), messageCategory: String(row.message_category), fromEmail: String(row.from_email), replyToEmail: String(row.reply_to_email),
          smsSender: String(row.sms_sender), physicalAddress: String(row.physical_address), trackingEnabled: bool(row.tracking_enabled),
          preferenceLinkEnabled: bool(row.preference_link_enabled),
        },
        links: links.results.map((link) => ({ label: String(link.label), destinationUrl: String(link.destination_url) })),
      };
    },

    async noteSenderApprovalRequired(id: string) {
      await client.prepare(`UPDATE recipient_steps SET last_error_code = 'sender-approval-required',
        last_error_detail = 'An operator must explicitly reapprove this saved revision with current sender evidence.'
        WHERE id = ? AND transport_disposition = 'queued'`).bind(id).run();
    },

    async markHandoffUnknown(
      id: string, leaseToken: string, now: Date, emailFrequencyWindowMs: number, senderLease?: SenderLease, requestJson?: string, provider?: string,
      lookupWindowMs?: number, reputationSince = now.getTime() - 30 * 86400000, destinationHash = '',
      sourceGeneration?: number, providerCredentialDigest?: string, installation?: Platform['agentInstallation'], about = 0,
    ) {
      const senderGuard = senderLease ? leaseGuard : '0';
      const statements = [client.prepare(
        `UPDATE recipient_steps SET transport_disposition = 'handoff-unknown', provider = COALESCE(?, provider), provider_credential_digest=?,
           dispatch_eligibility = CASE WHEN channel='email' THEN COALESCE(dispatch_eligibility,'eligible') END,
           handoff_started_at = ?, first_attempt_at=COALESCE(first_attempt_at,?), attempt_count=attempt_count+1,
           -- Without a provider lookup there is no lookup period to run out, so an unclear copy stays unclear.
           reconcile_until=CASE WHEN ?>0 THEN MIN(COALESCE(reconcile_until,?),?) END,
           last_error_code = CASE WHEN ? = 'sendgrid' THEN 'uncertain' ELSE last_error_code END, updated_at = ?
         WHERE ${recipientHandoffGuard(senderGuard, provider ?? 'unreported', reputationSince)} RETURNING id`,
      ).bind(provider ?? null, providerCredentialDigest??null, now.getTime(),now.getTime(),lookupWindowMs??0,now.getTime()+(lookupWindowMs??0),now.getTime()+(lookupWindowMs??0),provider ?? null, now.getTime(),
        id, leaseToken, now.getTime(), now.getTime(), now.getTime(), emailFrequencyWindowMs,
        requestJson ?? null, ...(senderLease ? leaseValues(senderLease, Date.now()) : []),
        ...installationValues(installation),
        // The welcome guard, then the customer guard, each bind the same live connection.
        ...installationValues(installation), provider??null, providerCredentialDigest??null,
        about, about, ...installationValues(installation), provider??null, providerCredentialDigest??null,sourceGeneration??null,destinationHash)];
      if (senderLease) statements.push(associationStatement(client, senderLease, 'handoff', id, leaseToken, now.getTime(),
        'changes() = 1', []));
      const results = await client.batch(statements);
      // D1 meta.changes also counts the flows' daily reservation triggers.
      return results[0].results.length === 1;
    },

    async saveOutboundRequest(input: {
      id: string;
      leaseToken: string;
      requestJson: string;
      trackedLinks: Array<{ tokenDigest: string; destinationUrl: string; originalDestinationUrl?:string; expiresAt: Date; catalogOnly?: boolean }>;
      now: Date;
    }) {
      const statements = input.trackedLinks.map((link) => client.prepare(
        `INSERT INTO tracked_links (token_digest, recipient_step_id, destination_url, expires_at, created_at, original_destination_url, revision_link_id)
         VALUES (?, ?, ?, ?, ?, ?, (SELECT MIN(l.id) FROM campaign_revision_links l
           JOIN recipient_steps r ON r.revision_id=l.revision_id
           WHERE r.id=? AND l.destination_url=? AND ?=0 HAVING COUNT(*)=1)) ON CONFLICT(token_digest) DO NOTHING`,
      ).bind(link.tokenDigest, input.id, link.destinationUrl, link.expiresAt.getTime(), input.now.getTime(), link.originalDestinationUrl??link.destinationUrl,
        input.id, link.originalDestinationUrl??link.destinationUrl, Number(link.catalogOnly ?? false)));
      statements.push(client.prepare(
        `UPDATE recipient_steps SET outbound_request_json = CASE WHEN handoff_started_at IS NULL AND ((attempt_count=0 AND json_type(outbound_request_json,'$.catalog')='object') OR json_extract(outbound_request_json,'$.footer') IS NOT json_extract(?,'$.footer')
           OR (json_extract(outbound_request_json,'$.footer')='relay' AND json_extract(outbound_request_json,'$.content.headers."List-Unsubscribe"') IS NULL)) THEN ? ELSE COALESCE(outbound_request_json, ?) END, updated_at = ?
         WHERE id = ? AND lease_token = ? AND transport_disposition = 'queued'`,
      ).bind(input.requestJson, input.requestJson, input.requestJson, input.now.getTime(), input.id, input.leaseToken));
      const results = await client.batch(statements);
      return results.at(-1)?.meta.changes === 1;
    },

    /** A delivered link forwards for the life of its message; `expires_at` ends only its click recording. */
    async trackedLink(tokenDigest: string) {
      const row = await client.prepare(
        `SELECT * FROM tracked_links WHERE token_digest = ?`,
      ).bind(tokenDigest).first<Row>();
      return row ? {
        recipientStepId: String(row.recipient_step_id),
        destinationUrl: String(row.destination_url),
        originalDestinationUrl:String(row.original_destination_url??row.destination_url),
        revisionLinkId: row.revision_link_id == null ? undefined : String(row.revision_link_id),
        recordsClicksUntil: Number(row.expires_at),
      } : undefined;
    },

    async recordClick(input: {
      recipientStepId: string;
      requestDigest: string;
      occurredAt: Date;
      automated: boolean;
      automationReason?: string;
      userAgent?: string;
      destinationUrl?: string;
      revisionLinkId?: string;
    }) {
      await client.prepare(
        `INSERT INTO link_click_facts
         (id, recipient_step_id, request_digest, occurred_at, automated, automation_reason, user_agent, created_at, destination_url, revision_link_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(request_digest) DO NOTHING`,
      ).bind(
        ulid(input.occurredAt.getTime()), input.recipientStepId, input.requestDigest, input.occurredAt.getTime(), input.automated ? 1 : 0,
        input.automationReason ?? null, input.userAgent ?? null, input.occurredAt.getTime(), input.destinationUrl ?? null, input.revisionLinkId ?? null,
      ).run();
    },

    readRevisionById(revisionId: string) {
      return client.prepare('SELECT * FROM campaign_revisions WHERE id = ?').bind(revisionId).first<Row>();
    },

    /** A reader who confirmed a new address keeps the copy approved for them. One write moves it, only while
     * nothing was ever handed over. The recorded move must lead from the approved address to the confirmed
     * one the contact has now. The lease ends here, so every check and the message itself start again. */
    async followReader(input: { id: string; leaseToken: string; from: string; to: string; now: Date }) {
      const { id, leaseToken, from, to } = input, now = input.now.getTime();
      const result = await client.prepare(`UPDATE recipient_steps SET destination=?, outbound_request_json=NULL, next_attempt_at=NULL,
          last_error_code=NULL, last_error_detail=NULL, lease_token=NULL, lease_expires_at=NULL, updated_at=?
        WHERE id=? AND lease_token=? AND lease_expires_at>? AND destination=? AND channel='email'
          AND transport_disposition='queued' AND attempt_count=0 AND first_attempt_at IS NULL AND provider IS NULL AND ${noHandoff}
          AND NOT EXISTS (SELECT 1 FROM welcome_nodes WHERE revision_id=recipient_steps.revision_id)
          AND NOT EXISTS (SELECT 1 FROM customer_flow_nodes WHERE revision_id=recipient_steps.revision_id)
          AND EXISTS (SELECT 1 FROM reader_address_changes moved
            JOIN contacts c ON c.id=moved.contact_id AND c.email=moved.to_email AND c.email_status='subscribed' AND c.merge_lock IS NULL
            JOIN contact_email_addresses a ON a.contact_id=c.id AND a.email=moved.to_email AND a.channel_status='subscribed'
            WHERE moved.contact_id=recipient_steps.contact_id AND moved.state='done' AND moved.from_email=recipient_steps.destination AND moved.to_email=?
              AND EXISTS (SELECT 1 FROM consent_evidence e WHERE e.contact_id=c.id AND e.channel='email' AND e.destination=a.email AND e.confirmed_at IS NOT NULL))
          AND NOT ${samePersonGotCopy}`)
        .bind(to, now, id, leaseToken, now, from, to, to).run();
      return result.meta.changes === 1;
    },

    async markSkipped(id: string, leaseToken: string, reason: string, now: Date, detail: string | null = null, exclusion: DispatchExclusion | null = null) {
      await client.prepare(
        `UPDATE recipient_steps SET transport_disposition = 'skipped', skip_reason = ?, terminal_at = ?,
           dispatch_eligibility = CASE WHEN channel='email' THEN COALESCE(dispatch_eligibility,?) END,
           lease_token = NULL, lease_expires_at = NULL, updated_at = ?, last_error_detail = COALESCE(?,last_error_detail)
         WHERE id = ? AND lease_token = ? AND transport_disposition IN ('queued', 'handoff-unknown')`,
      ).bind(reason, now.getTime(), exclusion, now.getTime(), detail, id, leaseToken).run();
    },

    async deferRecipient(id: string, leaseToken: string, retryAt: Date, reason: string, now: Date) {
      const due=Number.isFinite(retryAt.getTime())?retryAt.getTime():Number.MAX_SAFE_INTEGER;
      const deadlineReason=['sms-quiet-window','quiet-hours-deadline'].includes(reason)?'quiet-hours-deadline':reason==='sms-frequency-window'?'frequency-window-deadline':'send-window-expired';
      // A welcome email that waits for the gap after an issue gets its usual window from the end of that gap.
      if(reason==='frequency-window')await client.prepare(`UPDATE recipient_steps AS r SET
        send_by_at=max(r.send_by_at,min(w.ends_at,?)),reconcile_until=max(r.reconcile_until,min(w.ends_at,?)+n.reconciliation_ms)
        FROM welcome_nodes n JOIN welcome_runs w ON w.revision_id=n.flow_id
        WHERE n.revision_id=r.revision_id AND r.id=? AND r.lease_token=?`).bind(due+welcomeWindowMs,due+welcomeWindowMs,id,leaseToken).run();
      await client.prepare(`UPDATE recipient_steps SET
        transport_disposition=CASE WHEN MAX(?,?)>=send_by_at THEN 'skipped' ELSE 'queued' END,
        next_attempt_at=CASE WHEN MAX(?,?)>=send_by_at THEN NULL ELSE ? END,
        skip_reason=CASE WHEN MAX(?,?)>=send_by_at THEN ? ELSE NULL END,
        terminal_at=CASE WHEN MAX(?,?)>=send_by_at THEN ? ELSE NULL END,
        last_error_code=?,lease_token=NULL,lease_expires_at=NULL,updated_at=?
        WHERE id=? AND lease_token=? AND transport_disposition IN ('queued','handoff-unknown')`)
        .bind(due,now.getTime(),due,now.getTime(),due,due,now.getTime(),deadlineReason,due,now.getTime(),now.getTime(),reason,now.getTime(),id,leaseToken).run();
    },

    async deferPacedRecipient(id:string,leaseToken:string,retryAt:Date,now:Date,code='provider-pacing') {
      const due=Number.isFinite(retryAt.getTime())?retryAt.getTime():Number.MAX_SAFE_INTEGER;
      const deadlineReason=['sms-quiet-window','quiet-hours-deadline'].includes(code)?'quiet-hours-deadline':code==='sms-frequency-window'?'frequency-window-deadline':'send-window-expired';
      // A copy whose wait passes its send-by time stays queued until then: the owner can still give more time.
      const closesAt=deadlineReason==='send-window-expired'?now.getTime():due;
      await settleRetry(id, now, client.prepare(`UPDATE recipient_steps SET
        transport_disposition=CASE WHEN MAX(?,?)>=send_by_at THEN 'skipped' ELSE 'queued' END,
        next_attempt_at=CASE WHEN MAX(?,?)>=send_by_at THEN NULL ELSE MIN(?,send_by_at) END,
        skip_reason=CASE WHEN MAX(?,?)>=send_by_at THEN ? ELSE NULL END,
        terminal_at=CASE WHEN MAX(?,?)>=send_by_at THEN ? ELSE NULL END,
        attempt_count=MAX(0,attempt_count-1),first_attempt_at=CASE WHEN attempt_count=1 THEN NULL ELSE first_attempt_at END,
        handoff_started_at=NULL,lease_token=NULL,lease_expires_at=NULL,last_error_code=?,updated_at=?
        WHERE id=? AND lease_token=? AND transport_disposition='handoff-unknown'
          AND ${noReceipt}`)
        .bind(closesAt,now.getTime(),closesAt,now.getTime(),due,closesAt,now.getTime(),deadlineReason,closesAt,now.getTime(),now.getTime(),code,now.getTime(),id,leaseToken));
    },

    async recordHandoff(input: {
      id: string;
      leaseToken: string;
      provider: string;
      providerMessageId: string;
      disposition: 'accepted' | 'handoff-unknown';
      acceptedAt?: Date;
      actualSender?:string;
      now: Date;
    }) {
      await client.prepare(
        `UPDATE recipient_steps SET provider = ?, provider_message_id = ?, transport_disposition = ?, actual_sender=?,
           last_error_code = CASE WHEN ? = 'handoff-unknown' AND ? = 'sendgrid' THEN 'uncertain' ELSE NULL END,
           last_error_detail = CASE WHEN ? = 'handoff-unknown' AND ? = 'sendgrid' THEN 'Uncertain submission: operator review required. Never automatically retried.' ELSE NULL END,
           provider_accepted_at = ?, handed_off_at = CASE WHEN ? = 'accepted' THEN ? ELSE handed_off_at END,
           lease_token = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE id = ? AND lease_token = ? AND transport_disposition = 'handoff-unknown'`,
      ).bind(
        input.provider, input.providerMessageId || null, input.disposition, input.actualSender??null,
        input.disposition, input.provider, input.disposition, input.provider,
        input.acceptedAt?.getTime() ?? null, input.disposition, input.now.getTime(), input.now.getTime(), input.id, input.leaseToken,
      ).run();
    },

    async recordTransportFailure(input: {
      id: string;
      leaseToken: string;
      code: string;
      detail: string;
      permanent: boolean;
      now: Date;
      retryAt?: Date;
    }) {
      const update = client.prepare(
        `UPDATE recipient_steps SET transport_disposition = CASE WHEN ? THEN 'failed' ELSE 'queued' END,
           terminal_at = CASE WHEN ? THEN ? ELSE NULL END, handoff_started_at=NULL, next_attempt_at = ?, last_error_code = ?,
           last_error_detail = ?, lease_token = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE id = ? AND lease_token = ? AND transport_disposition IN ('queued', 'handoff-unknown')
           AND ${noReceipt}`,
      ).bind(
        input.permanent ? 1 : 0, input.permanent ? 1 : 0, input.now.getTime(), input.retryAt?.getTime() ?? null,
        input.code, input.detail, input.now.getTime(), input.id, input.leaseToken,
      );
      if (!input.permanent) return settleRetry(input.id, input.now, update);
      await update.run();
      return false;
    },

    async noteUnknownFailure(id: string, leaseToken: string, detail: string, now: Date) {
      await client.prepare(
        `UPDATE recipient_steps SET last_error_code = CASE WHEN provider = 'sendgrid' THEN 'uncertain' ELSE 'handoff-unknown' END, last_error_detail = ?,
           lease_token = NULL, lease_expires_at = NULL, updated_at = ?
         WHERE id = ? AND lease_token = ? AND transport_disposition = 'handoff-unknown'`,
      ).bind(detail, now.getTime(), id, leaseToken).run();
    },

    async listUnresolved(now: Date, limit = 100) {
      const rows = await client.prepare(
        `SELECT * FROM recipient_steps
         WHERE transport_disposition IN ('handoff-unknown', 'handed-off', 'accepted')
           AND NOT (transport_disposition='accepted' AND provider='rer')
         ORDER BY updated_at LIMIT ?`,
      ).bind(limit).all<Row>();
      return rows.results.map(recipientFromRow).map((item) => ({ ...item, expired: Boolean(item.reconcileUntil && item.reconcileUntil <= now) }));
    },

    async failUnconfirmed(id: string, now: Date) {
      await client.prepare(
        `UPDATE recipient_steps SET transport_disposition = 'failed', last_error_code = 'outcome-unconfirmed',
           last_error_detail = 'Provider lookup window expired without a confirmed outcome.', terminal_at = ?, updated_at = ?
         WHERE id = ? AND transport_disposition IN ('handoff-unknown', 'handed-off', 'accepted')`,
      ).bind(now.getTime(), now.getTime(), id).run();
    },

    /** Accepted by the relay, then ended there without going. */
    async noteRefusedAfterAcceptance(id: string, reason: string, now: Date) {
      await client.prepare(`UPDATE recipient_steps SET last_error_code=?,last_error_detail='Run Edit Run accepted this email and then did not send it.',updated_at=?
        WHERE id=? AND transport_disposition='failed'`).bind(reason, now.getTime(), id).run();
    },

    async saveReconciliationCursor(id: string, cursor: string | undefined, now: Date) {
      await client.prepare(
        `UPDATE recipient_steps SET reconcile_cursor = ?, updated_at = ?
         WHERE id = ? AND transport_disposition IN ('handoff-unknown', 'handed-off', 'accepted')`,
      ).bind(cursor ?? null, now.getTime(), id).run();
    },

  };
}
