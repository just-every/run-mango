import type { Database } from '@/core/platform/db/client';
import { assertCampaignReportReadable } from './campaign-recipient-query';

type StepEvidence = {
  sequence: number;
  approvedAt: number | null;
  approved: number | null;
  recipientSteps: number | null;
  recipients: number;
  eligible: number;
  permission: number;
  membership: number;
  other: number;
  accepted: number;
  pending: number;
};

// Each approved email reader has one frozen row per email step. Only the
// snapshot written with approval can establish the denominator. Draft checks
// and current audience membership are never substitutes for missing history.
export async function campaignEligibility(database: Database, campaignId: string, revisionId: string) {
  await assertCampaignReportReadable(database);
  const { results } = await database.$client.prepare(`
    SELECT s.sequence, a.approved_at approvedAt, c.eligible_contact_count approved,
      c.recipient_step_count recipientSteps, count(r.id) recipients,
      count(*) FILTER (WHERE r.dispatch_eligibility='eligible') eligible,
      count(*) FILTER (WHERE r.dispatch_eligibility='permission') permission,
      count(*) FILTER (WHERE r.dispatch_eligibility='membership') membership,
      count(*) FILTER (WHERE r.dispatch_eligibility='other') other,
      count(r.provider_accepted_at) accepted,
      count(*) FILTER (WHERE r.transport_disposition IN ('queued','handoff-unknown')) pending
    FROM campaign_revisions v
    JOIN campaign_steps s ON s.revision_id=v.id AND s.channel='email'
    LEFT JOIN campaign_approval_requests a ON a.campaign_id=v.campaign_id
      AND a.revision_id=v.id AND a.approved_at=v.approved_at
    LEFT JOIN campaign_audiences f ON f.revision_id=v.id AND f.as_of_at=a.approved_at
    LEFT JOIN campaign_audience_channel_counts c ON c.audience_id=f.id AND c.channel='email'
    LEFT JOIN recipient_steps r ON r.campaign_id=v.campaign_id AND r.revision_id=v.id
      AND r.step_id=s.id AND r.channel=s.channel
    WHERE v.campaign_id=? AND v.id=? AND (v.state='approved' OR (v.state='erasure-invalidated' AND v.approved_at IS NOT NULL))
    GROUP BY s.id ORDER BY s.sequence`).bind(campaignId, revisionId).all<StepEvidence>();
  if (!results.length) return null;
  const { approvedAt, approved, recipientSteps } = results[0];
  const atApproval = approved !== null && approved * results.length === recipientSteps ? approved : null;
  const steps = results.map(({ sequence, recipients, eligible, permission, membership, other, accepted, pending }) => {
    const checked = eligible + permission + membership + other;
    const intact = atApproval !== null && recipients === atApproval;
    const complete = intact && checked === atApproval;
    return {
      sequence, complete, checked, pending,
      unknown: atApproval === null || recipients > atApproval ? null : atApproval - checked,
      atDispatch: complete ? eligible : null,
      observed: checked ? { eligible, permission, membership, other } : null,
      recordedAcceptances: intact || accepted > 0 ? accepted : null,
    };
  });
  return { campaignId, revisionId, approvedAt, atApproval, steps };
}

export type CampaignEligibility = NonNullable<Awaited<ReturnType<typeof campaignEligibility>>>;
