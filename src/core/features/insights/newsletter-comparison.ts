import { flowMessage } from '../lifecycle/flow-revisions'
import type { Database } from '@/core/platform/db/client'
import { assertCampaignReportReadable } from './campaign-recipient-query'

export type Issue = { campaign_id: string; revision_id: string }

// Aggregate facts before joining. A retry has its own provider-handoff record.
// A reservation, local deferral or later delivery event is never a refusal.
const query = `
  WITH facts AS (
    SELECT recipient_step_id, count(*) outcomes,
      count(*) FILTER (WHERE outcome='rejected') refused,
      count(*) FILTER (WHERE outcome='unknown') uncertain
    FROM external_cost_facts
    WHERE campaign_id=?1 AND operation='provider-handoff' AND model_or_channel='email'
      AND outcome IN ('accepted','rejected','unknown','failed')
    GROUP BY recipient_step_id
  )
  SELECT v.version, v.approved_at, v.id=c.active_revision_id active, v.subject_test_ends_at IS NOT NULL testing,
    d.subject_test_result_json IS NOT NULL decided, r.subject_test_variant variant,
    CASE WHEN ac.eligible_contact_count=ac.recipient_step_count THEN ac.eligible_contact_count END target,
    CASE WHEN json_valid(f.exclusions) THEN CASE
      WHEN json_type(f.exclusions,'$."frequency-window"')='integer' THEN json_extract(f.exclusions,'$."frequency-window"')
      WHEN json_type(f.exclusions)='object' AND json_type(f.exclusions,'$."frequency-window"') IS NULL THEN 0
    END END approval_frequency,
    count(r.id) retained, count(r.dispatch_eligibility) checked,
    count(*) FILTER (WHERE r.dispatch_eligibility='eligible') passed,
    count(*) FILTER (WHERE r.dispatch_eligibility='permission') permission,
    count(*) FILTER (WHERE r.dispatch_eligibility='membership') membership,
    count(*) FILTER (WHERE r.dispatch_eligibility='other') other,
    count(*) FILTER (WHERE r.transport_disposition='skipped' AND r.skip_reason='frequency-window') frequency_exclusions,
    count(*) FILTER (WHERE r.transport_disposition='skipped') skipped,
    count(*) FILTER (WHERE r.transport_disposition='queued') queued,
    min(r.first_attempt_at) FILTER (WHERE r.attempt_count>0) earliest,
    max(r.first_attempt_at) FILTER (WHERE r.attempt_count>0) latest,
    count(r.first_attempt_at) FILTER (WHERE r.attempt_count>0) timed,
    count(*) FILTER (WHERE r.attempt_count>0) attempted,
    count(*) FILTER (WHERE r.attempt_count>1) retried,
    count(*) FILTER (WHERE r.provider_accepted_at IS NOT NULL AND r.attempt_count>1 AND p.refused>0) accepted_after_refusal,
    coalesce(sum(r.attempt_count),0) attempts,
    coalesce(sum(p.outcomes),0) recorded_outcomes,
    coalesce(sum(p.refused),0) refusals,
    coalesce(sum(p.uncertain),0) unknown_outcomes,
    count(*) FILTER (WHERE r.attempt_count<>coalesce(p.outcomes,0)) outcome_gaps,
    count(*) FILTER (WHERE r.transport_disposition='failed') failed,
    count(*) FILTER (WHERE r.last_error_code='outcome-unconfirmed') unconfirmed,
    count(*) FILTER (WHERE r.transport_disposition='handoff-unknown') handoff_unknown,
    count(*) FILTER (WHERE r.transport_disposition='handoff-unknown' AND r.provider_accepted_at IS NOT NULL) accepted_unknown,
    count(*) FILTER (WHERE r.transport_disposition='handoff-unknown' AND r.provider_accepted_at IS NULL) unknown_without_acceptance,
    count(r.provider_accepted_at) accepted_recipients,
    count(r.provider_accepted_at) FILTER (WHERE r.dispatch_eligibility='eligible') accepted_after_pass,
    count(r.provider_accepted_at) FILTER (WHERE r.dispatch_eligibility IS NULL) accepted_without_check,
    count(r.delivered_at) delivered,
    count(r.delivered_at) FILTER (WHERE r.provider_accepted_at IS NULL) delivered_without_recorded_acceptance
  FROM campaign_revisions v JOIN campaigns c ON c.id=v.campaign_id
  JOIN campaign_steps s ON s.revision_id=v.id AND s.channel='email'
  LEFT JOIN step_dispatches d ON d.revision_id=v.id AND d.step_id=s.id
  LEFT JOIN campaign_approval_requests a ON a.revision_id=v.id AND a.campaign_id=v.campaign_id
    AND a.approved_at=v.approved_at
  LEFT JOIN campaign_audiences f ON f.revision_id=v.id AND f.as_of_at=a.approved_at
  LEFT JOIN campaign_audience_channel_counts ac ON ac.audience_id=f.id AND ac.channel='email'
  LEFT JOIN recipient_steps r ON r.campaign_id=v.campaign_id AND r.revision_id=v.id
    AND r.step_id=s.id AND r.channel=s.channel
  LEFT JOIN facts p ON p.recipient_step_id=r.id
  WHERE v.campaign_id=?1 AND v.id=?2 AND (v.state='approved'
    OR (v.state='erasure-invalidated' AND v.approved_at IS NOT NULL))
    AND NOT ${flowMessage('v.id')}
    AND NOT EXISTS (SELECT 1 FROM campaign_steps x WHERE x.revision_id=v.id AND x.id<>s.id)
  GROUP BY r.subject_test_variant ORDER BY r.subject_test_variant`

const counts = ['retained', 'checked', 'passed', 'permission', 'membership', 'other',
  'frequency_exclusions', 'skipped', 'queued', 'attempted', 'retried', 'accepted_after_refusal', 'attempts',
  'recorded_outcomes', 'refusals', 'unknown_outcomes', 'outcome_gaps', 'failed',
  'unconfirmed', 'handoff_unknown', 'accepted_unknown', 'unknown_without_acceptance', 'accepted_recipients',
  'accepted_after_pass', 'accepted_without_check', 'delivered', 'delivered_without_recorded_acceptance'] as const

type Bucket = Record<typeof counts[number], number> & {
  approved_at: number | null
  earliest: number | null; latest: number | null; timed: number
  version: number; active: number; testing: number; decided: number
  variant: number | null; target: number | null; approval_frequency: number | null
}

function comparison(issue: Issue, rows: Bucket[]) {
  if (!rows.length) return null
  const { version, approved_at, active, testing, decided, target, approval_frequency } = rows[0]
  const intact = target !== null && rows.reduce((sum, row) => sum + row.retained, 0) === target
  // Single-step approvals enforce one row per frozen recipient. Each belongs
  // to exactly one bucket, even after erasure. Never sum across revisions.
  function totals(group: Bucket[]) {
    const values = Object.fromEntries(counts.map(key => [key, group.reduce((n, row) => n + row[key], 0)]))
    // Only the first counted attempt per row has a durable start time.
    // Pacing can clear that time while retaining a first eligibility pass.
    const timed = group.filter(row => row.timed > 0)
    const complete = intact && values.attempted > 0 &&
      timed.reduce((n, row) => n + row.timed, 0) === values.attempted
    return {
      first_attempt_window: complete ? {
        earliest: new Date(Math.min(...timed.map(row => row.earliest!))).toISOString(),
        latest: new Date(Math.max(...timed.map(row => row.latest!))).toISOString(),
      } : null,
      ...values, frozen: intact ? values.retained : null,
      eligible_at_first_check: intact && values.checked === values.retained ? values.passed : null,
      outcomes_complete: intact && values.outcome_gaps === 0,
    }
  }
  const sample = rows.filter(row => row.variant !== null)
  const remainder = rows.filter(row => row.variant === null)
  // The ids let an approved comparison be collected with its current counts.
  return {
    id: issue.revision_id,
    approved_at: approved_at === null ? null : new Date(approved_at).toISOString(),
    campaign_id: issue.campaign_id, revision_id: issue.revision_id, version, active: Boolean(active), at_approval: target, approval_frequency,
    total: totals(rows),
    subject_test: testing ? {
      waiting_for_winner: decided ? 0 : remainder[0]?.queued ?? 0,
      sample: totals(sample), variants: sample.map(row => ({ id: row.variant, variant: row.variant, ...totals([row]) })),
      remainder: totals(remainder),
    } : null,
  }
}

export async function newsletterComparison(database: Database, issues: Issue[]) {
  await assertCampaignReportReadable(database)
  const db = database.$client
  const snapshots = await db.batch<Bucket>(issues.map(issue =>
    db.prepare(query).bind(issue.campaign_id, issue.revision_id)))
  return snapshots.map(({ results }, i) => comparison(issues[i], results))
}
