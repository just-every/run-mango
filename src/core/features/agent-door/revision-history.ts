import type { Database } from '@/core/platform/db/client'
import { assertCampaignReportReadable } from '../insights/campaign-recipient-query'
import { transportTotals } from './issue-results.ts'
import { ToolRefusal } from '../../../vendor/base/agent-door/index.ts'

export const unknownCampaign = () => new ToolRefusal('invalid_arguments', 'No campaign has this campaign_id.', {
  field: 'campaign_id', reason: 'Unknown campaign.', next: 'Omit campaign_id to list recent issues.',
})

const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()

// Only additive step counts and time extrema cross the grouping boundary.
// A subject test has one email step, up to eight sample arms and a remainder.
const counters = [
  'recipients', 'queued', 'skipped', 'replacement_skips', 'cancellation_skips', 'attempted', 'attempts',
  'handed_off', 'handoff_unknown', 'accepted', 'accepted_handoff_unknown', 'unresolved', 'failed',
  'delivered', 'delivered_without_recorded_acceptance', 'bounced', 'complaints', 'unsubscribes',
  'suppressed', 'clicked', 'outcome_unconfirmed',
] as const
const timestamps = {
  first_scheduled_at: Math.min, last_scheduled_at: Math.max, first_dispatch_at: Math.min,
  first_attempt_at: Math.min, last_handoff_started_at: Math.max, last_handed_off_at: Math.max,
  first_accepted_at: Math.min, last_accepted_at: Math.max,
  last_delivered_at: Math.max, last_bounced_at: Math.max,
}
type Bucket = {
  revision_id: string
  version: number
  active: number
  approved_at: number | null
  cutoff: number | null
  winner: number | null
  tracking: number
  erased: number | null
  variant: number | null
  more: number
} & Record<typeof counters[number], number> & Record<keyof typeof timestamps, number | null>

function revision(buckets: Bucket[]) {
  const { revision_id, version, active, approved_at, cutoff, winner } = buckets[0]
  const totals = (rows: Bucket[]) => Object.fromEntries(counters.map(key =>
    [key, rows.reduce((sum, row) => sum + row[key], 0)]))
  const times = Object.fromEntries((Object.keys(timestamps) as (keyof typeof timestamps)[]).map(key => {
    const recorded = buckets.map(row => row[key]).filter(value => value !== null)
    return [key, recorded.length ? iso(timestamps[key](...recorded)) : null]
  }))
  const sample = buckets.filter(row => row.variant !== null)
  const remainder = buckets.find(row => row.variant === null)
  return {
    revision_id, version, active: Boolean(active), approved_at: iso(approved_at), ...times, ...totals(buckets),
    click_coverage: !buckets[0].tracking ? 'tracking_off' : buckets.some(row => row.erased) ? 'erased' : 'retained_only',
    ...(cutoff !== null || sample.length ? { subject_test: {
      cutoff: iso(cutoff), selected_variant: winner,
      sample: totals(sample),
      variants: sample.map(row => ({ variant: row.variant, ...totals([row]) })),
      remainder: remainder ? totals([remainder]) : null,
    } } : {}),
  }
}

export async function revisionHistory(database: Database, campaignId: string, limit: number, before: number | null) {
  await assertCampaignReportReadable(database)
  const db = database.$client
  if (!await db.prepare('SELECT 1 FROM campaigns WHERE id=?').bind(campaignId).first()) throw unknownCampaign()

  // Page the unique (campaign_id, version) index before reading recipient steps.
  // Never join individual events into the denominator. Late events update the
  // original step, even when the campaign now points at a different revision.
  const { results } = await db.prepare(`
    WITH candidates AS (
      SELECT v.id, v.campaign_id, v.version, v.id IS c.active_revision_id active,
        v.approved_at, v.subject_test_ends_at cutoff, v.tracking_enabled tracking
      FROM campaign_revisions v JOIN campaigns c ON c.id=v.campaign_id
      WHERE v.campaign_id=? AND v.version < COALESCE(?, 9223372036854775807)
        AND EXISTS (SELECT 1 FROM campaign_steps s WHERE s.revision_id=v.id AND s.channel='email'
          AND (v.approved_at IS NOT NULL OR v.state='approved' OR EXISTS (
            SELECT 1 FROM recipient_steps r WHERE r.campaign_id=v.campaign_id AND r.revision_id=v.id
              AND r.step_id=s.id AND r.channel=s.channel)))
      ORDER BY v.version DESC LIMIT ?
    ), page AS (
      SELECT *, (SELECT count(*) FROM candidates)>? more FROM candidates ORDER BY version DESC LIMIT ?
    )
    SELECT v.id revision_id, v.version, v.active, v.approved_at, v.cutoff, v.tracking, v.more,
      max(CASE WHEN v.cutoff IS NOT NULL AND json_extract(d.subject_test_result_json,'$.variant') BETWEEN 0 AND 7
        THEN json_extract(d.subject_test_result_json,'$.variant') END) winner,
      r.subject_test_variant variant, min(s.scheduled_at) first_scheduled_at, max(s.scheduled_at) last_scheduled_at,
      min(d.started_at) first_dispatch_at, min(r.first_attempt_at) first_attempt_at,
      max(r.handoff_started_at) last_handoff_started_at, max(r.handed_off_at) last_handed_off_at,
      min(r.provider_accepted_at) first_accepted_at, max(r.provider_accepted_at) last_accepted_at,
      max(r.delivered_at) last_delivered_at, max(r.bounced_at) last_bounced_at,
      count(r.id) recipients,
      count(*) FILTER (WHERE r.attempt_count>0 OR r.first_attempt_at IS NOT NULL OR r.handoff_started_at IS NOT NULL) attempted,
      coalesce(sum(r.attempt_count),0) attempts,
      count(r.handed_off_at) handed_off, ${transportTotals},
      count(*) FILTER (WHERE r.transport_disposition='skipped' AND r.skip_reason='schedule-replaced') replacement_skips,
      count(*) FILTER (WHERE r.transport_disposition='failed' AND r.last_error_code='outcome-unconfirmed') outcome_unconfirmed,
      count(r.complained_at) complaints, count(r.message_unsubscribed_at) unsubscribes, count(r.suppressed_at) suppressed,
      count(*) FILTER (WHERE EXISTS (SELECT 1 FROM link_click_facts f WHERE f.recipient_step_id=r.id AND f.automated=0)) clicked,
      max(r.destination='') erased
    FROM page v JOIN campaign_steps s ON s.revision_id=v.id AND s.channel='email'
    LEFT JOIN step_dispatches d ON d.revision_id=v.id AND d.step_id=s.id
    LEFT JOIN recipient_steps r ON r.campaign_id=v.campaign_id AND r.revision_id=v.id AND r.step_id=s.id AND r.channel=s.channel
    GROUP BY v.id, r.subject_test_variant ORDER BY v.version DESC, r.subject_test_variant
  `).bind(campaignId, before, limit + 1, limit, limit).all<Bucket>()
  const groups = new Map<string, Bucket[]>()
  for (const row of results) {
    const group = groups.get(row.revision_id) ?? []
    group.push(row)
    groups.set(row.revision_id, group)
  }
  const rows = [...groups.values()].map(revision)
  return {
    campaign_id: campaignId, rows, next_before_version: results[0]?.more ? rows.at(-1)!.version : null,
    note: 'Retained email revisions, newest version first. UTC times reflect stored steps and events. Missing times are null. Approval, schedule and dispatch start alone do not prove an attempt. '
      + 'recipients counts retained email recipient steps including skips. attempted counts steps with an attempt counter or start time. attempts sums counters including retries. Sample variants are zero-based. '
      + 'Counts overlap. An ID-less 202 counts in accepted and handoff_unknown. outcome_unconfirmed is a subset of failed. Delivery can precede acceptance. Only delivered confirms delivery. clicked counts steps with retained non-automated clicks. '
      + 'Erasure, disabled tracking and older history can leave gaps. Zero means none recorded. Never infer consent or resend safety. Reconcile uncertainty with the owner.',
  }
}
