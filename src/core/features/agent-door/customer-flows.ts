import type { Platform } from '@/core/shared/platform'
import { defineTool, ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { findingNextStep, readableKind } from '../campaigns/approval-finding-words'
import { askOnce } from '../company-mail/ask-once'
import { companyMailRelay } from '../company-mail/connection'
import { outsideOffWords } from '../company-mail/words'
import type { WelcomeMessage } from '../flows/drafts'
import { customerPlan, serviceNote } from '../flows/customer-plan'
import { previewPeople } from '../flows/customer-people'
import { customerReasons, type CustomerReason } from '../flows/customer-reasons'
import { summarize } from '../flows/customer-report'
import { keyOf, knownTriggers, replyEvent, triggerKey, usualEvents, type CustomerRules } from '../flows/customer-triggers'
import { checkWelcome } from '../flows/welcome-plan'
import { messageText } from './card-text'
import type { NewsletterDesk } from './newsletter-desk'
import { flowWarning } from './sender-check'
import { flowKind, redact, welcomeClasses } from './welcome-tools'

const eventInput = { type: 'string', minLength: 1, maxLength: 100 }
export const customerInput = {
  trigger: { ...eventInput, description: 'A recorded event that starts the flow, such as trial.started or subscription.canceled. Read mango.flows.options for the names in use.' },
  date_trigger: { type: 'object', description: 'A date held on the contact, plus an offset. Eleven months after last_service is {"property":"last_service","months":11}.',
    properties: { property: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,99}$' }, months: { type: 'integer', minimum: 0, maximum: 60 },
      days: { type: 'integer', minimum: -365, maximum: 365 }, hour_utc: { type: 'integer', minimum: 0, maximum: 23 } },
    required: ['property'], additionalProperties: false },
  reason_id: { type: 'string', pattern: '^[0-9a-f-]{36}$', description: 'The owner reason from mango.flows.options. May be omitted when exactly one usable reason covers the trigger.' },
  goal_event: { ...eventInput, description: 'The recorded event that ends the flow for a person, such as subscription.created or booking.created.' },
  goal_lookback_days: { type: 'integer', minimum: 0, maximum: 365, description: 'Also count a goal recorded this many days before the trigger. Use the trial length for trial.ending. Default 0.' },
  send_within_hours: { type: 'integer', minimum: 1, maximum: 168, description: 'A message not sent this long after it fell due is dropped. Default 48.' },
  enroll_days: { type: 'integer', minimum: 1, maximum: 730, description: 'How long after activation a new event or date can still start the flow. Default 365.' },
}
const only = Object.keys(customerInput).filter(key => key !== 'trigger' && key !== 'date_trigger')
const invalid = (message: string) => new ToolRefusal('invalid_arguments', message)

async function supported(platform: Platform, reasons: CustomerReason[]) {
  const known = await knownTriggers(platform.database.$client)
  const covered = reasons.filter(reason => reason.state !== 'withdrawn').flatMap(reason => reason.triggers).filter(key => !key.startsWith('date:'))
  return { known, events: [...new Set([...usualEvents, ...known.events.map(event => event.name), ...covered])], dates: known.dates }
}

/** Turns the draft's arguments into rules, or refuses with what is supported.
 * Null when this is a newsletter welcome. */
export async function customerRulesFrom(platform: Platform, args: Record<string, unknown>, messages?: WelcomeMessage[]) {
  const event = args.trigger as string | undefined
  const date = args.date_trigger as { property: string; months?: number; days?: number; hour_utc?: number } | undefined
  const stray = only.filter(key => args[key] !== undefined)
  if (event === undefined && !date) {
    if (stray.length) throw invalid(`${stray.join(', ')} belongs to a customer flow. Add trigger or date_trigger, or leave it out for a newsletter welcome.`)
    return null
  }
  if (event !== undefined && date) throw invalid('Pass trigger for a recorded event or date_trigger for a date held on the contact, not both.')
  const reasons = await customerReasons(platform), { events, dates } = await supported(platform, reasons)
  const names = `Supported events: ${events.join(', ')}. Supported dates (date_trigger.property): ${dates.map(item => item.property).join(', ') || 'none defined yet'}. Leave both out for a newsletter welcome.`
  if (event !== undefined && !events.includes(event)) throw invalid(`${redact(event)} is not a supported trigger. ${names}`)
  if (date && !dates.some(item => item.property === date.property)) throw invalid(`No date property ${date.property} is defined. ${names}`)
  const goal = args.goal_event as string | undefined
  if (!goal || !triggerKey.test(goal) || goal.startsWith('date:')) throw invalid('A customer flow needs goal_event, the recorded event that makes the next message untrue, such as subscription.created or booking.created.')
  if (goal === event) throw invalid('goal_event must differ from trigger.')
  if (!messages?.length) throw invalid('A customer flow needs messages. There is no starter copy for it.')
  if (messages.some((message, index) => index && message.delay_hours < 24)) throw invalid('Keep at least 24 hours between messages.')
  const rules: CustomerRules = {
    trigger: date ? { date: date.property, months: date.months ?? 0, days: date.days ?? 0, hourUtc: date.hour_utc ?? 15 } : { event: event! },
    goalEvent: goal, goalLookbackDays: args.goal_lookback_days as number ?? 0,
    sendWithinHours: args.send_within_hours as number ?? 48, enrollDays: args.enroll_days as number ?? 365,
  }
  const key = keyOf(rules.trigger), covering = reasons.filter(reason => reason.state === 'usable' && reason.triggers.includes(key))
  const chosen = args.reason_id as string | undefined
  if (chosen && !reasons.some(reason => reason.id === chosen)) throw invalid('No such reason is recorded for this company. Read mango.flows.options.')
  rules.reasonId = chosen ?? (covering.length === 1 ? covering[0].id : undefined)
  return { rules, saved: { starts_on: key, goal_event: goal, reason_id: rules.reasonId ?? null,
    ...(rules.reasonId ? {} : { reason_note: covering.length ? 'Several usable reasons cover this trigger. Save again with reason_id.' : 'No usable owner reason covers this trigger yet. ' + ownerStep(platform) }),
    hours_after_trigger: messages.reduce<number[]>((all, message) => [...all, (all.at(-1) ?? 0) + message.delay_hours], []) } }
}
const ownerStep = (platform: Platform) =>
  `Ask the owner to record one at ${platform.config.publicBaseUrl.origin}/app/flows under Reasons to write to customers, then save the draft again. An agent cannot record it.`

// A blocker is a short code in the activation contract. This says what it
// means, who can clear it and where.
const words: Record<string, [string, 'owner' | 'agent', string]> = {
  owner_delegation_required: ['The owner has not delegated welcome sending, or the sending connection is missing or changed.', 'owner', 'Set limits under Flows, Delegate welcome sending, on a deployment with a mail provider. mango.flows.activate joins the tool list after that: list the tools again and preview once more.'],
  owner_reason_required: ['No owner reason is attached to this flow.', 'owner', 'Record a reason under Flows, Reasons to write to customers. Then save the draft again.'],
  reason_withdrawn: ['The owner withdrew this reason.', 'owner', 'Record a new reason, then save the draft again with its reason_id.'],
  reason_connection_changed: ['No mail provider is connected, or it changed after the owner recorded this reason.', 'owner', 'Connect a mail provider, then confirm the connection beside the reason under Flows.'],
  business_stopped: ['The owner pressed Stop for this company.', 'owner', 'Only the owner can start again at /agents.'],
  reason_does_not_cover_trigger: ['The owner reason does not cover this trigger.', 'agent', 'Use a reason that covers it, or ask the owner to record one.'],
  contact_limit: ['max_contacts is above the owner’s limit.', 'agent', 'Preview again with a lower max_contacts.'],
  tracking_not_delegated: ['The owner has not allowed click tracking here.', 'agent', 'Preview again with tracking_enabled false.'],
  'campaign.separate-approval': ['This company requires a second person to approve every campaign.', 'owner', 'Agent activation stays off while that rule is on in Settings.'],
  'message.personalisation': ['A merge field has no fallback or is not a known field.', 'agent', 'Write it as {{displayName | fallback: there}} and save the draft again.'],
  superseded: ['A newer draft replaced this one.', 'agent', 'Preview the newest revision_id.'],
  activation_changed: ['Limits, sender, copy or settings changed since this flow was activated.', 'agent', 'Use the original max_contacts and tracking choice, or retire this flow and activate a new draft.'],
  live: ['This flow is already live.', 'agent', 'Read mango.flows.report.'],
  retired: ['This flow was retired and cannot run again.', 'agent', 'Save a new draft.'],
  welcome_in_use: ['Another welcome series is live or paused.', 'agent', 'Retire it with mango.flows.pause first.'],
  sender_evidence_missing: ['The sender is not verified for sending.', 'owner', 'Complete the sender check in Settings.'],
}
export const explainBlocker = (blocker: string) => {
  const [says, who, next_step] = words[blocker] ?? [`${readableKind(blocker)}.`, /^(mail\.|message\.email-(sender|identity|configured|authentication|address))/.test(blocker) ? 'owner' : 'agent', findingNextStep(blocker)] as const
  return { blocker, says, who, next_step }
}

const reasonView = (reason: CustomerReason) => ({ reason_id: reason.id, state: reason.state, kind: reason.kind, words: redact(reason.words),
  covers: redact(reason.covers), shown_in_every_message: redact(reason.shown), triggers: reason.triggers, limits: reason.limits,
  recorded_at: new Date(reason.recordedAt).toISOString() })
const rulesView = (kind: CustomerReason['kind']) => kind === 'service'
  ? 'Service message. Reaches a customer who left the newsletter earlier. Never reaches a suppressed, bounced, complained or erased address, someone who opted out after the event, or someone who unsubscribed from a customer message. ' + serviceNote
  : 'Marketing to an existing customer. No newsletter consent is needed or created. Any newsletter opt-out, topic opt-out, pause, suppression, bounce, complaint or erasure stops it. Every message carries the newsletter’s unsubscribe link and header.'

export async function customerPreview(work: NewsletterDesk, args: Record<string, unknown>, ctx: ToolContext) {
  const platform = work.services.lifecycleRuntime.platform, db = platform.database.$client
  const plan = await customerPlan(platform, args.revision_id as string, args.max_contacts as number, args.tracking_enabled as boolean)
  if (!plan) return null
  const { rules, reason, review } = plan, now = ctx.now()
  const [nodes, authority, found, others, known, used] = await Promise.all([
    checkWelcome(plan, platform, work.repository), work.welcomeDecision(ctx, welcomeClasses(plan), flowKind(plan)),
    previewPeople(platform, rules, review.revision_id, plan.messages[0].delay, reason, plan.sender.displayName, plan.startedAt, plan.enrollUntil, now),
    db.prepare("SELECT revision_id,state FROM customer_flow_runs WHERE trigger_key=? AND revision_id<>? AND state<>'retired' LIMIT 20")
      .bind(plan.key, review.revision_id).all<{ revision_id: string; state: string }>(),
    knownTriggers(db), db.prepare('SELECT count(*) n FROM customer_flow_nodes n JOIN recipient_steps r ON r.revision_id=n.revision_id WHERE n.flow_id=? AND n.position=1')
      .bind(review.revision_id).first<number>('n'),
  ])
  const blockers = [...plan.blockers, ...nodes.flatMap(node => node.blockers)], seen = new Set(known.events.map(event => event.name))
  // The checks above have just asked the relay. They know nobody by name yet, so the owner's switch is said here.
  const ownerRequest = companyMailRelay(platform.config) && await askOnce(platform.database)
  const advisories = [
    ...(ownerRequest ? [`${outsideOffWords} Until then a message to anyone who did not confirm a subscription waits, and ends unsent ${rules.sendWithinHours} hours after it fell due.`] : []),
    ...('event' in rules.trigger && !seen.has(rules.trigger.event) ? [`No ${rules.trigger.event} event is recorded yet. Nobody starts until one arrives.`] : []),
    ...(!seen.has(rules.goalEvent) ? [`No ${rules.goalEvent} event is recorded yet. If the system that knows about it never records it, the flow cannot stop on it.`] : []),
    ...(!seen.has(replyEvent) ? [`Mango cannot read a mailbox. A reply stops the flow only when your inbox or help desk records an ${replyEvent} event for the contact.`] : []),
    ...(!reason ? ['Who would get it is counted as marketing until a reason is attached.'] : []),
    ...(others.results.length ? ['Another flow uses this trigger. A person written to by one is not written to by the other about the same event.'] : []),
  ]
  // Read after the message checks above, which inspected the sender.
  const check = await work.senderCheck()
  return {
    sender_check: { ...check, warning: flowWarning(check, plan.endsAt) },
    authority, activation: review, draft_stamp: plan.saved.stamp, blockers, to_resolve: [...new Set(blockers)].map(explainBlocker), advisories,
    ...(ownerRequest ? { owner_request: ownerRequest } : {}),
    trigger: plan.key, trigger_rule: rules.trigger, goal_event: rules.goalEvent, goal_lookback_days: rules.goalLookbackDays,
    reason: reason ? reasonView(reason) : null, permission: rulesView(reason?.kind ?? 'marketing'),
    who: summarize(found, Math.max(0, review.max_contacts - (used ?? 0)), !!args.include_people, now),
    timing: { each_message_expires_after_hours: rules.sendWithinHours, starts_people_until: new Date(plan.enrollUntil).toISOString(),
      last_possible_send: new Date(plan.endsAt).toISOString(), minimum_hours_between_any_two_emails: 24,
      late_events: 'A message whose hour has passed by more than the limit is never sent, however late the event is recorded.' },
    stops_on: [rules.goalEvent, replyEvent, 'opt-out', 'suppression', 'the date or event no longer being true'],
    once: 'Each person enters this flow once and gets each message at most once.', other_flows_on_trigger: others.results,
    provider: plan.provider ?? null, maximum_messages: plan.exposure, maximum_usd_cents: plan.amount,
    open_estimates: plan.opens.enabled, analytics_tags: plan.analytics.enabled, sender_name: redact(plan.sender.displayName),
    messages: plan.messages.map((message, index) => ({ position: index + 1, delay_hours: message.wait, hours_after_trigger: message.delay,
      subject: redact(message.subject), preheader: redact(message.preheader), text: redact(messageText(message)), links: message.links.length, blockers: nodes[index].blockers })),
    next: blockers.length ? 'Clear to_resolve first. Steps marked owner are the owner’s to do.' : 'Use mango.flows.activate with a new idempotency_key. Company policy decides.',
  }
}

export const flowOptions = (platform: Platform) => defineTool({
  name: 'mango.flows.options', title: 'See what can start a flow and which reasons exist',
  description: 'Read this before mango.flows.draft for a customer flow. Lists supported trigger events with how many people have each recorded, date properties, the reasons the owner recorded for writing to customers with their limits, flows that are live or paused, and what is missing. welcome_series names the welcome that is live or paused, for whom it starts and when it ends. Counts only.',
  scope: 'flows:read', readOnly: true, untrusted: true, classes: ['standard'], clauses: ['FLOW-002', 'SURFACE-002', 'SURFACE-007'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run() {
    const reasons = await customerReasons(platform), { events, dates, known } = await supported(platform, reasons)
    const { results: flows } = await platform.database.$client.prepare(`SELECT w.revision_id,w.trigger_key trigger_name,w.reason_id,w.state,w.version
      FROM customer_flow_runs w WHERE w.state<>'retired' ORDER BY w.started_at DESC LIMIT 100`).all()
    const welcome = await platform.database.$client.prepare(`SELECT revision_id,state,version,max_contacts,started_at,ends_at
      FROM welcome_runs WHERE state<>'retired'`).first<{ started_at: number; ends_at: number }>()
    const recorded = new Map(known.events.map(event => [event.name, event]))
    return { result: {
      events: events.map(name => ({ trigger: redact(name), people_recorded: recorded.get(name)?.people ?? 0,
        last_recorded_at: recorded.get(name)?.last_at ? new Date(recorded.get(name)!.last_at!).toISOString() : null })),
      dates: dates.map(date => ({ property: date.property, label: redact(date.label) })),
      reasons: reasons.map(reasonView), flows,
      welcome_series: welcome ? { ...welcome, started_at: new Date(welcome.started_at).toISOString(), ends_at: new Date(welcome.ends_at).toISOString(),
        starts_for: 'Whoever signs up for the first time on a Mango form and confirms, after started_at. Imported readers and people who come back never get it.',
        next: 'mango.flows.report with this revision_id counts each letter.' } : null,
      welcome: 'Leave trigger and date_trigger out of mango.flows.draft for a newsletter welcome.',
      reply_event: replyEvent,
      record_events: 'Events and contact dates arrive through the integration API described in the integrations guide.',
      next: reasons.some(reason => reason.state === 'usable') ? 'Save a draft with a trigger the reason covers, goal_event and messages.' : 'No usable owner reason yet. ' + ownerStep(platform),
    } }
  },
})
