import type { Platform } from '@/core/shared/platform'
import { assertCampaignReportReadable } from '../insights/campaign-recipient-query'
import { loadSenderSettings } from '../settings/sender-persistence'
import { graphSchema } from './graph'
import { readDraft } from './drafts'
import { customerReasons } from './customer-reasons'
import { liveCustomer, usedToday, validCustomerNodes } from './customer-authority'
import { peopleChecked, previewPeople } from './customer-people'
import { keyOf } from './customer-triggers'
import { welcomeValues } from './welcome-authority'

/** Counts by outcome and by day, plus a bounded list of opaque contact IDs
 * when the caller asked for it. Never an address or a name. */
export function summarize(found: Awaited<ReturnType<typeof previewPeople>>, contacts: number, list: boolean, now: number) {
  const eligible = found.people.filter(person => person.why === null).sort((a, b) => a.first_message_due - b.first_message_due)
  const tally = (keys: string[]) => {
    const counts: Record<string, number> = {}
    for (const key of keys) counts[key] = (counts[key] ?? 0) + 1
    return counts
  }
  const when = eligible.slice(0, contacts), iso = (at: number) => new Date(at).toISOString()
  const complete = found.truncated ? { complete: false, note: `Only the ${peopleChecked} most recent were checked. More people exist.` } : { complete: true }
  return {
    named_by_trigger: found.people.length, ...complete, would_get_it: when.length,
    would_not: tally([...found.people.flatMap(person => person.why ?? []), ...eligible.slice(contacts).map(() => 'over-max-contacts')]),
    first_messages_due_now: when.filter(person => person.first_message_due <= now).length,
    first_messages_by_day: tally(when.map(person => iso(Math.max(now, person.first_message_due)).slice(0, 10)).slice(0, 5000)),
    ...(list ? { people: [...when, ...found.people.filter(person => person.why)].slice(0, 50).map(person => ({
      contact_id: person.contact_id, gets_it: person.why === null, ...(person.why ? { why_not: person.why } : {}),
      triggered_at: iso(person.started_by), first_message_due: iso(person.first_message_due) })) } : {}),
    future: 'People whose event is recorded later are not counted here. Each is checked again just before every message.',
  }
}

/** Null when the revision is not a customer flow. */
export async function customerReport(platform: Platform, id: string) {
  const db = platform.database.$client, now = Date.now(), saved = await readDraft(db, id)
  const graph = saved && graphSchema.safeParse(JSON.parse(saved.graph_json)), rules = graph?.data?.customer
  if (!saved || !graph?.success || !rules) return null
  await assertCampaignReportReadable(platform.database)
  const reason = (await customerReasons(platform)).find(item => item.id === rules.reasonId)
  const [run, steps, exits, costs, pending] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT w.revision_id,w.version,w.state,w.started_at,w.enroll_until,w.ends_at,w.max_contacts,
        ${usedToday('w.reason_id')} attempts_today,json_extract(d.row,'$.decision') decision,json_extract(d.row,'$.operation_id') operation_id,
        v.state review_state,(${validCustomerNodes} AND ${liveCustomer}) allowed
      FROM customer_flow_runs w LEFT JOIN agent_door_audit d ON d.id=w.decision_id
      LEFT JOIN agent_door_reviews v ON v.id=json_extract(d.row,'$.review.id') WHERE w.revision_id=?`)
      .bind(...await welcomeValues(platform), id),
    db.prepare(`SELECT n.position,n.due_hours hours_after_trigger,c.state campaign_state,v.tracking_enabled,count(r.id) enrolled,
        EXISTS(SELECT 1 FROM campaign_channel_pauses p WHERE p.revision_id=n.revision_id AND p.resumed_at IS NULL) channel_held,
        count(*) FILTER(WHERE r.transport_disposition='queued') queued,
        count(*) FILTER(WHERE r.transport_disposition='handoff-unknown') handoff_unknown,
        count(r.handed_off_at) handed_off,count(r.provider_accepted_at) accepted,count(r.delivered_at) delivered,
        count(r.bounced_at) bounced,count(r.complained_at) complained,count(r.suppressed_at) suppressed,
        count(r.message_unsubscribed_at) unsubscribed,
        count(*) FILTER(WHERE r.transport_disposition='failed') failed,count(*) FILTER(WHERE r.transport_disposition='skipped') skipped,
        count(*) FILTER(WHERE EXISTS(SELECT 1 FROM link_click_facts f WHERE f.recipient_step_id=r.id AND f.automated=0)) clicked,
        count(*) FILTER(WHERE EXISTS(SELECT 1 FROM open_estimate_facts f WHERE f.recipient_step_id=r.id)) open_estimates
      FROM customer_flow_nodes n JOIN campaign_revisions v ON v.id=n.revision_id JOIN campaigns c ON c.id=v.campaign_id
      LEFT JOIN recipient_steps r ON r.revision_id=n.revision_id WHERE n.flow_id=? GROUP BY n.position ORDER BY n.position`).bind(id),
    db.prepare(`SELECT n.position,r.skip_reason reason,count(*) people FROM customer_flow_nodes n
      JOIN recipient_steps r ON r.revision_id=n.revision_id WHERE n.flow_id=? AND r.transport_disposition='skipped'
      GROUP BY n.position,r.skip_reason ORDER BY n.position,people DESC`).bind(id),
    db.prepare(`SELECT f.currency,count(*) facts,sum(f.reported_cost_micros) priced_subtotal_micros,
        count(*) FILTER(WHERE f.reported_cost_micros IS NULL) unpriced,count(*) FILTER(WHERE f.outcome IN ('unknown','prepared')) uncertain
      FROM external_cost_facts f JOIN recipient_steps r ON r.id=f.recipient_step_id JOIN customer_flow_nodes n ON n.revision_id=r.revision_id
      WHERE n.flow_id=? AND f.outcome<>'not-sent' GROUP BY f.currency`).bind(id),
    db.prepare(`SELECT count(*) requests FROM agent_door_approvals WHERE state='pending'
        AND json_extract(saved,'$.tool')='mango.flows.activate' AND json_extract(saved,'$.args.revision_id')=? AND json_extract(saved,'$.expires_at')>?`)
      .bind(id, new Date(now).toISOString()),
  ])
  const { allowed, ...row } = run.results[0] ?? { revision_id: id, version: 0, state: 'draft' }
  const active = row.state === 'live' || row.state === 'paused'
  const first = Number(steps.results[0]?.hours_after_trigger ?? 0), entered = Number(steps.results[0]?.enrolled ?? 0)
  const ahead = active ? summarize(await previewPeople(platform, rules, id, first, reason, (await loadSenderSettings(platform)).displayName,
    Number(row.started_at), Number(row.enroll_until), now), Math.max(0, Number(row.max_contacts) - entered), false, now) : null
  return { ...row, authority_current: allowed === 1, trigger: keyOf(rules.trigger), goal_event: rules.goalEvent,
    send_within_hours: rules.sendWithinHours, longest_wait_hours: Math.max(0, ...steps.results.map(step => Number(step.hours_after_trigger))),
    reason: reason ? { id: reason.id, state: reason.state, kind: reason.kind, words: reason.words, covers: reason.covers, recorded_at: new Date(reason.recordedAt).toISOString() } : null,
    pending_approvals: pending.results[0].requests, steps: steps.results, exits: exits.results, not_yet_started: ahead, costs: costs.results,
    ...(active ? { last_possible_send: new Date(Number(row.ends_at)).toISOString() } : {}),
    note: 'A person whose goal was already recorded never enters, so exits count only people who had a message due. Acceptance and delivery can overlap. Unknown handoffs require reconciliation. Never resend to resolve uncertainty.' }
}
