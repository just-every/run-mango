import { acceptedReaders } from './issue-coverage.ts'
import { copyReasonRows, copyReasons, type CopyRow } from './copy-reasons.ts'
import type { CampaignPerformanceRow } from '@/core/features/insights/campaign-performance-model'
import type { AttributionPolicy } from '@/core/features/insights/attribution-policy'
import { attributionProjection } from '@/core/features/insights/attribution-projection'
import { recipientOutcomeCte } from '@/core/features/insights/campaign-recipient-query'
import { scheduledAgent } from '../lifecycle/schedule-authority'
import type { Platform } from '@/core/shared/platform'

const fraction = (part: number, total: number) => total ? part / total : null

// Use the same transport evidence for the issue, sample arms and remainder.
// An acceptance can overlap an unknown handoff. Delivery can arrive first.
export const transportTotals = `count(provider_accepted_at) accepted,
  count(*) FILTER (WHERE transport_disposition='delivered') delivered,
  count(*) FILTER (WHERE transport_disposition='delivered' AND provider_accepted_at IS NULL) delivered_without_recorded_acceptance,
  count(*) FILTER (WHERE transport_disposition='handoff-unknown' AND provider_accepted_at IS NOT NULL) accepted_handoff_unknown,
  count(*) FILTER (WHERE transport_disposition='queued') queued,
  count(*) FILTER (WHERE transport_disposition='bounced') bounced,
  count(*) FILTER (WHERE provider_accepted_at IS NOT NULL AND transport_disposition NOT IN ('delivered','bounced','failed')) unresolved,
  count(*) FILTER (WHERE transport_disposition='handoff-unknown') handoff_unknown,
  count(*) FILTER (WHERE transport_disposition='failed') failed,
  count(*) FILTER (WHERE transport_disposition='skipped') skipped,
  count(*) FILTER (WHERE transport_disposition='skipped' AND skip_reason='campaign-cancelled') cancellation_skips`

const deliveryTotals = `${transportTotals},
  ${acceptedReaders('outcomes')},
  count(*) FILTER (WHERE transport_disposition='queued' AND (
    last_error_code IS NOT NULL OR EXISTS (SELECT 1 FROM campaign_channel_pauses p
      WHERE p.revision_id=outcomes.revision_id AND p.channel=outcomes.channel AND p.resumed_at IS NULL)
  )) held,
  count(*) FILTER (WHERE transport_disposition='bounced' AND bounce_type='hard') hard_bounces`

/** One revision, email only. Choose winners across all campaigns and channels first.
 * A goal observed for a recipient is not necessarily a conversion for this issue. */
export async function issueResults(platform: Platform, issue: CampaignPerformanceRow, policy: AttributionPolicy) {
  const db = platform.database.$client
  const projection = attributionProjection(policy)
  const scope = [issue.campaignId, issue.revisionId]
  const [delivery, engagement, people, goals, test, groups, reasons] = await db.batch([
    db.prepare(`${recipientOutcomeCte}
      SELECT ${deliveryTotals},
        count(*) FILTER (WHERE transport_disposition='failed' AND last_error_code='outcome-unconfirmed') outcome_unconfirmed
      FROM outcomes WHERE channel='email'`).bind(...scope),
    db.prepare(`WITH clicks AS (
        SELECT f.destination_url, f.automated, c.id person FROM link_click_facts f
        JOIN recipient_steps r ON r.id=f.recipient_step_id LEFT JOIN contacts c ON c.id=r.contact_id
        WHERE r.campaign_id=? AND r.revision_id=? AND r.channel='email'
      ), positions AS (
        SELECT destination_url,json_group_array(sequence) positions FROM campaign_revision_links WHERE revision_id=? GROUP BY destination_url
      ), counts AS (
        SELECT destination_url,count(*) FILTER (WHERE automated=0) human,
          count(DISTINCT CASE WHEN automated=0 THEN person END) people, sum(automated) automated
        FROM clicks GROUP BY destination_url
      )
      SELECT positions,counts.* FROM positions FULL JOIN counts USING(destination_url)`)
      .bind(...scope, issue.revisionId),
    db.prepare(`SELECT count(DISTINCT c.id) unique_clickers FROM recipient_steps r
      JOIN contacts c ON c.id=r.contact_id JOIN link_click_facts f ON f.recipient_step_id=r.id
      WHERE r.campaign_id=? AND r.revision_id=? AND r.channel='email' AND f.automated=0`).bind(...scope),
    db.prepare(`WITH ${projection.sql}, recipients AS (
        SELECT * FROM recipient_steps WHERE campaign_id=? AND revision_id=? AND channel='email'
      )
      SELECT CASE WHEN a.recipient_step_id IS NULL THEN 'unknown' WHEN r.id IS NULL THEN 'other' ELSE 'issue' END credit,
        f.destination_url, count(*) goals
      FROM report_conversions e
      LEFT JOIN attribution_projection a ON a.order_source_record_id=e.order_source_record_id
      LEFT JOIN recipients r ON r.id=a.recipient_step_id
      LEFT JOIN link_click_facts f ON f.id=a.click_fact_id AND f.recipient_step_id=r.id
      WHERE r.id IS NOT NULL OR EXISTS (SELECT 1 FROM recipients s
        WHERE s.contact_id=e.contact_id AND s.handoff_started_at<=e.attributed_at)
      GROUP BY credit,f.destination_url`).bind(...projection.bindings, ...scope),
    db.prepare(`SELECT json_array_length(v.subject_test_json,'$.subjects') variants,
        v.subject_test_ends_at cutoff, d.subject_test_result_json result
      FROM campaign_revisions v JOIN campaign_steps s ON s.revision_id=v.id
      LEFT JOIN step_dispatches d ON d.revision_id=v.id AND d.step_id=s.id
      WHERE v.campaign_id=? AND v.id=? AND v.subject_test_ends_at IS NOT NULL`).bind(...scope),
    db.prepare(`${recipientOutcomeCte}
      SELECT subject_test_variant variant, count(*) recipients, ${deliveryTotals},
        count(*) FILTER (WHERE EXISTS (SELECT 1 FROM link_click_facts f
          WHERE f.recipient_step_id=outcomes.id AND f.automated=0)) clicked
      FROM outcomes WHERE channel='email' AND EXISTS (SELECT 1 FROM campaign_revisions v
        WHERE v.id=outcomes.revision_id AND v.subject_test_ends_at IS NOT NULL)
      GROUP BY subject_test_variant ORDER BY subject_test_variant`).bind(...scope),
    db.prepare(copyReasonRows).bind(...scope),
  ])
  const experiment = test.results[0] as { variants: number; cutoff: number; result: string | null } | undefined
  const buckets = groups.results as { variant: number | null; queued: number; held: number }[]
  const remainder = buckets.find(row => row.variant === null)
  const counts = delivery.results[0] as Record<string, number> & {queued: number; delivered: number; handoff_unknown: number; outcome_unconfirmed: number}
  // Report a policy or review hold even before the first queue tick.
  const authority = await scheduledAgent(platform, issue.revisionId)
  if (authority && !authority.allowed) {
    counts.held = counts.queued
    for (const bucket of buckets) bucket.held = bucket.queued
  }
  const conversions = goals.results as {credit: string; destination_url: string | null; goals: number}[]
  const total = (credit?: string) => conversions.reduce((sum, row) => sum + (!credit || credit === row.credit ? row.goals : 0), 0)
  const observed = total(), unknown = total('unknown'), attributed = total('issue')
  const clicks = engagement.results as {positions: string | null; destination_url: string | null; human: number | null; people: number; automated: number}[]
  // A destination shared by multiple authored links has one token. Expose only
  // positions, never URLs, tracking parameters, free-text labels or recipient IDs.
  const links = clicks.filter(row => row.positions).map(row => ({
    positions: (JSON.parse(row.positions!) as number[]).sort((a,b) => a-b),
    human_clicks: row.human ?? 0, unique_clickers: row.people ?? 0, automated_requests: row.automated ?? 0,
    attributed_goals: conversions.find(goal => goal.credit === 'issue' && goal.destination_url === row.destination_url)?.goals ?? 0,
  })).sort((a,b) => a.positions[0] - b.positions[0])
  return {
    ...counts,
    ...copyReasons(reasons.results as CopyRow[]),
    ...(authority ? { decision: authority.decision, review_state: authority.reviewState,
      review_mode: authority.decision === 'review' ? authority.reviewMode ?? 'pre_send' : null,
      ...(counts.queued && !authority.allowed ? { authority_hold:
        authority.reviewState === 'flagged' ? 'Review flagged at /agents.'
        : authority.reviewState === 'open' && authority.reviewMode !== 'retrospective' ? 'Waiting for a review mark at /agents.'
        : 'Check current sending authority and delegation in Settings and /agents.' } : {}) } : {}),
    ...(experiment ? { subject_test: {
      cutoff: new Date(experiment.cutoff).toISOString(), variant_count: experiment.variants,
      variants: buckets.filter(row => row.variant !== null), remainder: remainder ?? null,
      waiting_for_winner: experiment.result ? 0 : remainder?.queued ?? 0,
      decision: experiment.result ? JSON.parse(experiment.result) : null,
    } } : {}),
    unresolved_fraction_of_accepted: fraction(counts.unresolved, counts.accepted),
    human_clicks: issue.totalClicks, unique_clickers: (people.results[0] as {unique_clickers: number}).unique_clickers,
    automated_requests: clicks.reduce((n,r) => n + (r.automated ?? 0), 0),
    unknown_link_clicks: clicks.reduce((n,r) => n + (r.positions ? 0 : r.human ?? 0), 0),
    links,
    attribution: {
      metric: policy.metric, click_window_days: policy.clickWindowDays, method: 'latest non-automated click',
      cohort: 'Recorded goals for email recipients since first handoff of this revision, including retained attribution. Other campaigns and channels compete for credit. Unrecorded goals are unknown.',
      observed, attributed, credited_elsewhere: total('other'), unattributed: unknown, unattributed_fraction: fraction(unknown, observed),
      attributed_without_link: attributed - links.reduce((n, link) => n + link.attributed_goals, 0),
      revenue_by_currency: issue.revenueByCurrency,
    },
  }
}
