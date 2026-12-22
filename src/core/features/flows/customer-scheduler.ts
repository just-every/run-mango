import type { Platform } from '@/core/shared/platform'
import type { LifecycleRepository } from '../lifecycle/repository'
import type { EligibilityResult } from '../lifecycle/types'
import { marketingFrequencyWindowMs } from '../lifecycle/policies'
import { preferenceDay } from '../audience/preference-options'
import { readPreferenceRestriction } from '../audience/preference-eligibility'
import { contactPersonalisation } from '../audience/contact-personalisation'
import { propertyDefinitions, propertyPersonalisation, readPropertyFields } from '../audience/properties/read'
import { closeCustomerFlow } from './welcome-control'
import { customerHold } from './customer-authority'
import { elsewhere, onPath, primaryAddress, writable } from './customer-people'
import { hour, keyOf, recorded, replyEvent, triggerFacts, type CustomerRules } from './customer-triggers'

const batchSize = 100
type Node = { revision_id: string; position: number; due_hours: number; reconciliation_ms: number }
type Run = { revision_id: string; kind: 'service' | 'marketing'; rules: string; max_contacts: number; started_at: number; enroll_until: number }

/** Nothing waits as a row until its own hour. A person enters when the first
 * message falls due, so an imported history spreads over its own dates, and
 * anything already past its send window is never written. */
export async function scheduleCustomerFlows(platform: Platform, at: number) {
  const db = platform.database.$client
  await db.batch(reopened(db, at))
  const { results: runs } = await db.prepare(`SELECT w.revision_id,r.kind,json_extract(d.graph_json,'$.customer') rules,
      w.max_contacts,w.started_at,w.enroll_until,w.ends_at<=? ended
    FROM customer_flow_runs w JOIN customer_reasons r ON r.id=w.reason_id JOIN flow_draft_revisions d ON d.id=w.revision_id
    WHERE w.state='live' OR (w.state='paused' AND w.ends_at<=?)`).bind(at, at).all<Run & { ended: number }>()
  for (const run of runs) {
    if (run.ended) {
      await db.batch(closeCustomerFlow(db, 'retired', 'scheduler', 'system', at, 'w.revision_id=? AND w.ends_at<=?', [run.revision_id, at]))
      continue
    }
    const nodes = (await db.prepare('SELECT * FROM customer_flow_nodes WHERE flow_id=? ORDER BY position').bind(run.revision_id).all<Node>()).results
    if (!(await customerHold(platform, nodes[0].revision_id))?.allowed) continue
    const rules = JSON.parse(run.rules) as CustomerRules
    await db.batch(nodes.flatMap((node, index) => [
      index ? next(db, rules, node, nodes[index - 1], at) : enter(db, run, rules, node, at),
      // The instant that began this path, kept with the recipient as its evidence.
      db.prepare(`INSERT INTO campaign_revision_candidates(id,revision_id,contact_id,contact_identity_key,matched_at,created_at)
        SELECT lower(hex(randomblob(16))),revision_id,contact_id,contact_identity_key,scheduled_at-${node.due_hours * hour},?
        FROM recipient_steps WHERE revision_id=? AND created_at=?
        ON CONFLICT(revision_id,contact_identity_key) DO NOTHING`).bind(at, node.revision_id, at),
    ]))
  }
}

// A Worker from before customer flows ends their messages like an issue once
// nobody waits. After a return from one, a flow that is not retired goes on.
function reopened(db: D1Database, at: number) {
  const own = `SELECT n.revision_id FROM customer_flow_nodes n JOIN customer_flow_runs w ON w.revision_id=n.flow_id WHERE w.state<>'retired'`
  return [
    db.prepare(`UPDATE campaigns SET state='dispatching',updated_at=? WHERE state='completed' AND active_revision_id IN (${own})`).bind(at),
    db.prepare(`UPDATE step_dispatches SET state='dispatching',completed_at=NULL,updated_at=? WHERE state='completed' AND revision_id IN (${own})`).bind(at),
  ]
}

const columns = `INSERT INTO recipient_steps(id,campaign_id,revision_id,step_id,contact_id,contact_identity_key,channel,
  destination,idempotency_key,transport_disposition,attempt_count,scheduled_at,next_attempt_at,send_by_at,reconcile_until,created_at,updated_at)`
const values = (rules: CustomerRules, node: Node) => {
  const by = `d.due+${rules.sendWithinHours * hour}`
  return `lower(hex(randomblob(16))),v.campaign_id,v.id,s.id,d.contact_id,d.identity_key,'email',a.email,
    v.campaign_id||':'||v.id||':'||s.id||':'||d.identity_key,'queued',0,d.due,d.due,${by},${by}+${node.reconciliation_ms},?,?`
}
const message = 'JOIN campaign_revisions v ON v.id=? JOIN campaign_steps s ON s.revision_id=v.id'

function enter(db: D1Database, run: Run, rules: CustomerRules, node: Node, at: number) {
  const facts = triggerFacts(rules), goal = recorded(rules.goalEvent, 'd.contact_id', 'd.goal_from')
  const allowed = run.kind === 'service' ? "<>'suppressed'" : "NOT IN ('suppressed','unsubscribed')"
  return db.prepare(`WITH d AS (SELECT f.contact_id,f.contact_id identity_key,f.at,f.goal_from,f.at+${node.due_hours * hour} due FROM (${facts.sql}) f)
    ${columns} SELECT ${values(rules, node)}
    FROM d JOIN contacts c ON c.id=d.contact_id AND c.merge_lock IS NULL AND c.email_status ${allowed}
    JOIN contact_email_addresses a ON a.id=${primaryAddress('d.contact_id')} AND a.channel_status ${allowed} ${message}
    WHERE d.due>=? AND d.due<=? AND d.due>? AND d.at<?
      AND NOT ${goal.sql} AND NOT ${onPath('d.contact_id')} AND NOT ${elsewhere('d.contact_id', 'd.at')}
    ORDER BY d.due,d.contact_id LIMIT max(0,min(${batchSize},?-(SELECT count(*) FROM recipient_steps WHERE revision_id=?)))
    ON CONFLICT(revision_id,step_id,contact_identity_key) DO NOTHING`)
    .bind(...facts.params, at, at, node.revision_id, run.started_at, at, at - rules.sendWithinHours * hour, run.enroll_until,
      ...goal.params, run.revision_id, run.revision_id, keyOf(rules.trigger), run.revision_id, run.max_contacts, node.revision_id)
}

// A later message is due by the same first instant. One that fell due while
// the flow was paused or held is recorded, then expires unsent. Two contacts
// merged on this path are one person, who gets the rest of it once.
function next(db: D1Database, rules: CustomerRules, node: Node, previous: Node, at: number) {
  const waiting = (row: string) => `${row}.revision_id=?1 AND ${row}.transport_disposition IN ('accepted','delivered')
        AND NOT EXISTS(SELECT 1 FROM recipient_steps done WHERE done.revision_id=?2 AND done.contact_identity_key=${row}.contact_identity_key)`
  return db.prepare(`WITH d AS (SELECT p.contact_id,p.contact_identity_key identity_key,p.scheduled_at+${(node.due_hours - previous.due_hours) * hour} due
      FROM recipient_steps p WHERE ${waiting('p')}
        AND NOT EXISTS(SELECT 1 FROM recipient_steps got WHERE got.contact_id=p.contact_id AND got.revision_id=?2)
        AND NOT EXISTS(SELECT 1 FROM recipient_steps twin WHERE twin.contact_id=p.contact_id AND twin.id<p.id AND ${waiting('twin')}))
    ${columns} SELECT ${values(rules, node)}
    FROM d JOIN contact_email_addresses a ON a.id=${primaryAddress('d.contact_id')} ${message}
    WHERE d.due<=? ORDER BY d.due,d.contact_id LIMIT ${batchSize}
    ON CONFLICT(revision_id,step_id,contact_identity_key) DO NOTHING`)
    .bind(previous.revision_id, node.revision_id, at, at, node.revision_id, at)
}

/** Whether this message is still true and still allowed, read again before
 * every handoff. Null when the revision is not part of a customer flow. */
export async function customerEligibility(platform: Platform, repository: LifecycleRepository,
  envelope: NonNullable<Awaited<ReturnType<LifecycleRepository['getDeliveryEnvelope']>>>, now: Date, exceptRecipientStepId?: string): Promise<EligibilityResult | null> {
  const db = platform.database.$client, { contactId, revisionId, channel } = envelope.recipient
  const flow = await db.prepare(`SELECT r.kind,json_extract(d.graph_json,'$.customer') rules,c.matched_at at,f.due_hours first_hours,
      (SELECT generation FROM audience_source_authority WHERE id=1) generation
    FROM customer_flow_nodes n JOIN customer_flow_runs w ON w.revision_id=n.flow_id JOIN customer_reasons r ON r.id=w.reason_id
    JOIN flow_draft_revisions d ON d.id=w.revision_id JOIN customer_flow_nodes f ON f.flow_id=n.flow_id AND f.position=1
    LEFT JOIN campaign_revision_candidates c ON c.revision_id=n.revision_id AND c.contact_id=?
    WHERE n.revision_id=?`).bind(contactId, revisionId)
    .first<{ kind: 'service' | 'marketing'; rules: string; at: number | null; first_hours: number; generation: number }>()
  if (!flow) return null
  const refuse = (reason: string, exclusion: 'permission' | 'membership' | 'other' = 'other', retryAt?: number): EligibilityResult =>
    ({ eligible: false, reason, exclusion, ...(retryAt ? { retryAt: new Date(retryAt) } : {}) })
  if (flow.at === null) return refuse('contact-merged')
  const rules = JSON.parse(flow.rules) as CustomerRules, facts = triggerFacts(rules, JSON.stringify([contactId]))
  const goal = recorded(rules.goalEvent, 'f.contact_id', 'f.goal_from')
  const reply = recorded(replyEvent, 'f.contact_id', String(flow.at + flow.first_hours * hour))
  const current = await db.prepare(`SELECT f.at,f.since,${goal.sql} goal,${reply.sql} reply FROM (${facts.sql}) f`)
    .bind(...goal.params, ...reply.params, ...facts.params).first<{ at: number; since: number; goal: number; reply: number }>()
  // A repeated report of the same event may carry a slightly later time.
  if (!current || Math.abs(current.at - flow.at) >= 24 * hour) return refuse('trigger-no-longer-true', 'membership')
  if (current.goal) return refuse('goal-recorded', 'membership')
  if (current.reply) return refuse('replied', 'membership')
  // A dated reminder is about the date held, months before the hour it falls due.
  const about = Math.min(flow.at, current.since)
  const answer = (await writable(platform, flow.kind, envelope.revision.senderName, [{ id: contactId, at: about }], +now)).get(contactId)!
  if ('reason' in answer) return refuse(answer.reason, 'permission')
  if (answer.destination !== envelope.recipient.destination) return refuse('address-changed')
  const [history, restriction, contact, definitions, fields] = await Promise.all([
    repository.readMarketingHistory(contactId, channel, exceptRecipientStepId), readPreferenceRestriction(db, contactId),
    db.prepare('SELECT display_name displayName,email_time_zone timeZone FROM contacts WHERE id=?').bind(contactId)
      .first<{ displayName: string; timeZone: string | null }>(),
    propertyDefinitions(db), readPropertyFields(db, contactId),
  ])
  // Waiting is safe: the send window ends it. Another email never ends a path.
  if (history.unresolvedHandoff) return refuse('frequency-window', 'other', +now + 15 * 60000)
  const apart = Math.max(marketingFrequencyWindowMs('email', platform.config), (restriction?.emailIntervalDays ?? 0) * preferenceDay)
  const free = history.lastMarketingAt ? +history.lastMarketingAt + apart : 0
  if (free > +now) return refuse('frequency-window', 'other', free)
  return { eligible: true, sourceGeneration: flow.generation, about, contact: { contactId, destination: answer.destination,
    timeZone: contact?.timeZone ?? undefined,
    personalisation: { ...propertyPersonalisation(definitions, fields), ...contactPersonalisation({ displayName: contact?.displayName ?? '' }, answer.destination) } } }
}
