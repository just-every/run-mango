import type { Platform } from '@/core/shared/platform'
import { assertCampaignReportReadable } from '../insights/campaign-recipient-query'
import { confirmations } from './welcome-confirmations'
import { cutoffSql, remaining, windowMs, type WelcomeClock } from './welcome-window'
import { liveWelcome, validNodes, welcomeValues } from './welcome-authority'

// Count the native rows, including their anonymized terminal states. The
// response has no recipient keys, outbound content, destinations or raw
// provider reasons. Acceptance, delivery and tracking evidence can overlap.
export async function welcomeReport(platform: Platform, id: string) {
  const db = platform.database.$client
  await assertCampaignReportReadable(platform.database)
  const now = Date.now()
  const [run,steps,costs,pending,waiting] = await db.batch<Record<string,unknown>>([
    db.prepare(`SELECT w.revision_id,w.version,w.state,w.started_at,w.ends_at,${cutoffSql} cutoff_at,w.max_contacts,w.daily_attempts,
        COALESCE((SELECT attempts FROM welcome_usage WHERE utc_day=unixepoch()/86400),0) attempts_today,
        json_extract(d.row,'$.decision') decision,json_extract(d.row,'$.operation_id') operation_id,
        json_extract(choice.detail_json,'$.limits.usdCentsPerAttempt') usd_cents_per_attempt,
        v.state review_state,(${validNodes} AND ${liveWelcome}) allowed
      FROM welcome_runs w LEFT JOIN agent_door_audit d ON d.id=w.decision_id
      LEFT JOIN lifecycle_audit_entries choice ON choice.id=w.delegation_id
      LEFT JOIN agent_door_reviews v ON v.id=json_extract(d.row,'$.review.id')
      WHERE w.revision_id=?`).bind(...await welcomeValues(platform),id),
    db.prepare(`SELECT n.position,n.delay_hours,c.state campaign_state,v.tracking_enabled,count(r.id) enrolled,
        EXISTS(SELECT 1 FROM campaign_channel_pauses p WHERE p.revision_id=n.revision_id
          AND p.resumed_at IS NULL) channel_held,
        count(*) FILTER(WHERE r.transport_disposition='queued') queued,
        count(*) FILTER(WHERE r.transport_disposition='queued' AND r.scheduled_at IS NULL) awaiting_prior,
        count(*) FILTER(WHERE r.transport_disposition='handoff-unknown') handoff_unknown,
        count(r.handed_off_at) handed_off,count(r.provider_accepted_at) accepted,count(r.delivered_at) delivered,
        count(r.bounced_at) bounced,count(r.complained_at) complained,count(r.suppressed_at) suppressed,
        count(r.message_unsubscribed_at) unsubscribed,
        count(*) FILTER(WHERE r.transport_disposition='failed') failed,
        count(*) FILTER(WHERE r.transport_disposition='skipped') skipped,
        count(*) FILTER(WHERE r.skip_reason='contact-erased') erased,
        count(*) FILTER(WHERE r.dispatch_eligibility='permission') permission_exits,
        count(*) FILTER(WHERE r.skip_reason='frequency-window') frequency_exits,
        count(*) FILTER(WHERE r.skip_reason='send-window-expired') expired,
        count(*) FILTER(WHERE r.skip_reason='earlier-step-exited') earlier_exits,
        count(*) FILTER(WHERE r.skip_reason='campaign-cancelled') retired,
        count(*) FILTER(WHERE EXISTS(SELECT 1 FROM link_click_facts f WHERE f.recipient_step_id=r.id AND f.automated=0)) clicked,
        count(*) FILTER(WHERE EXISTS(SELECT 1 FROM open_estimate_facts f WHERE f.recipient_step_id=r.id)) open_estimates
      FROM welcome_nodes n JOIN campaign_revisions v ON v.id=n.revision_id JOIN campaigns c ON c.id=v.campaign_id
      LEFT JOIN recipient_steps r ON r.revision_id=n.revision_id
      WHERE n.flow_id=? GROUP BY n.position ORDER BY n.position`).bind(id),
    db.prepare(`SELECT f.currency,count(*) facts,sum(f.reported_cost_micros) priced_subtotal_micros,
        count(*) FILTER(WHERE f.reported_cost_micros IS NULL) unpriced,
        count(*) FILTER(WHERE f.outcome IN ('unknown','prepared')) uncertain
      FROM external_cost_facts f JOIN recipient_steps r ON r.id=f.recipient_step_id
      JOIN welcome_nodes n ON n.revision_id=r.revision_id
      WHERE n.flow_id=? AND f.outcome<>'not-sent' GROUP BY f.currency`).bind(id),
    db.prepare(`SELECT count(*) requests FROM agent_door_approvals
      WHERE state='pending' AND json_extract(saved,'$.tool')='mango.flows.activate'
        AND json_extract(saved,'$.args.revision_id')=? AND json_extract(saved,'$.expires_at')>?`)
      .bind(id,new Date(now).toISOString()),
    db.prepare(`${confirmations('w.revision_id=?',10000)}
      SELECT count(*) waiting_confirmations, count(*) FILTER(WHERE confirmed_at<=?
        OR (SELECT cutoff_at FROM first_node)<=(SELECT checked_at FROM clock)) stale_confirmations FROM entries`)
      .bind(id,now,now-windowMs),
  ])
  const {allowed,...row} = run.results[0] ?? {revision_id:id,version:0,state:'draft'}
  const clock = run.results.length ? remaining(row as WelcomeClock,now) : null
  return { ...row, ...clock, ...waiting.results[0], authority_current:allowed === 1,
    pending_approvals:pending.results[0].requests, steps:steps.results, costs:costs.results,
    note:'Waiting confirmations include stale triggers up to remaining capacity. Stale triggers cannot enroll. Remaining time does not override holds or limits. Acceptance and delivery can overlap. Unknown handoffs require reconciliation. Never resend to resolve uncertainty. Erasure can remove tracking and cost facts.' }
}
