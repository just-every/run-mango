import type { Platform } from '@/core/shared/platform'
import { handoffCoverage, type HandoffCoverage } from '../insights/handoff-coverage'
import { companyMailWait } from '../company-mail/words'
import { flowMessage } from '../lifecycle/flow-revisions'
import { scheduledAgent } from '../lifecycle/schedule-authority'
import { boundPolicy } from '../lifecycle/transport-policy'

const minute = 60_000
const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
/** Mango works its queue once a minute, so a change shows in the minute after it falls due. */
const nextLook = (at: number, now: number) => (Math.ceil(Math.max(at, now) / minute) + 1) * minute

type Step = {
  revision: string; channel: string; waiting: number; due: number | null; deadline: number | null; reapproval: number; unverified: number
  leaving: number; lease: number | null; unknown: number; timed: number; settles: number | null; silent: number; expired: number; estimate: number | null
  lookup_ended: number; other_failure: number; awaiting_report: number
}
type Pause = { revision: string; channel: string; reason: string; check_at: number }

// These waits end when a person acts. Every other wait has a time at which Mango tries again.
const people: Record<string, string> = {
  'agent-authority': 'Waiting for a review mark or current sending authority at /agents.',
  'operator-pause': 'Staff paused this issue. They resume it on the issue page.',
  'provider-configuration': 'The mail connection cannot send newsletters yet. The owner checks it in Settings.',
  'sender-approval-required': 'The sender details changed after approval. Staff approve the issue again.',
  'sender-check-ended': 'No sender check was in force when Mango last tried. An owner sends a new check in Settings, under Sender identity, and confirms it. Mango then tries again by itself.',
}
const timed: Record<string, string> = {
  'provider-outage': 'The mail provider is not answering. Mango checks it again.',
  'provider-or-reputation-hold': 'Sending is held by the provider or by the sender’s recent bounces and complaints. Mango checks it again.',
  'source-freshness': 'The store data behind the audience is not current. Mango checks it again.',
}
const ownerWaits = new Set(['company-mail-off', 'company-mail-domain', 'company-mail-key', 'company-mail-reply'])
const needsPerson = (reason: string) => Object.hasOwn(people, reason) || ownerWaits.has(reason)
const waitWords = (reason: string) => people[reason] ?? timed[reason] ?? companyMailWait(reason) ?? 'Sending is held. Staff see the cause on the issue page.'

const unknownRow = `r.transport_disposition='handoff-unknown' AND NOT (r.lease_token IS NOT NULL AND COALESCE(r.lease_expires_at,0)>?1)`
const leavingRow = `r.transport_disposition='handoff-unknown' AND r.lease_token IS NOT NULL AND r.lease_expires_at>?1`
// SendGrid never expires a lookup. A copy without a lookup period has none to run out.
const timedRow = `${unknownRow} AND r.reconcile_until IS NOT NULL AND COALESCE(r.provider,'')<>'sendgrid'`

/** What each issue still waits for and when to look again, in counts. Welcomes and customer flows never finish, so they are left out. */
export async function openWork(platform: Platform, revisionIds: string[]) {
  const now = Date.now(), db = platform.database.$client, ids = JSON.stringify(revisionIds)
  const [steps, pauses, coverage] = await db.batch([
    db.prepare(`SELECT r.revision_id revision, r.channel,
        count(*) FILTER (WHERE r.transport_disposition='queued') waiting,
        max(MAX(COALESCE(r.next_attempt_at,0),COALESCE(r.scheduled_at,0))) FILTER (WHERE r.transport_disposition='queued') due,
        max(r.send_by_at) FILTER (WHERE r.transport_disposition='queued') deadline,
        count(*) FILTER (WHERE r.transport_disposition='queued' AND r.last_error_code='sender-approval-required') reapproval,
        count(*) FILTER (WHERE r.transport_disposition='queued' AND r.last_error_code IN ('sender-verification:observation-stale','sender-verification:observation-missing','sender-verification:observation-revoked')) unverified,
        count(*) FILTER (WHERE ${leavingRow}) leaving, max(r.lease_expires_at) FILTER (WHERE ${leavingRow}) lease,
        count(*) FILTER (WHERE ${unknownRow}) unknown,
        count(*) FILTER (WHERE ${timedRow}) timed, max(r.reconcile_until) FILTER (WHERE ${timedRow}) settles,
        count(*) FILTER (WHERE ${unknownRow} AND r.provider='rer' AND r.reconcile_until IS NULL) silent,
        count(*) FILTER (WHERE r.transport_disposition='skipped' AND r.skip_reason='send-window-expired') expired,
        max(r.transport_disposition='failed' AND r.last_error_code IS 'outcome-unconfirmed') lookup_ended,
        max(r.transport_disposition='failed' AND r.last_error_code IS NOT 'outcome-unconfirmed') other_failure,
        max(r.transport_disposition IN ('accepted','handed-off') AND r.provider IS NOT 'rer') awaiting_report,
        (SELECT d.estimated_completion_at FROM step_dispatches d WHERE d.step_id=r.step_id AND d.state='dispatching') estimate
      FROM recipient_steps r WHERE r.revision_id IN (SELECT value FROM json_each(?2)) AND NOT ${flowMessage('r.revision_id')}
      GROUP BY r.revision_id, r.step_id, r.channel`).bind(now, ids),
    db.prepare(`SELECT p.revision_id revision, p.channel, p.reason, MAX(p.resume_check_at, COALESCE((SELECT max(o.next_probe_at)
        FROM provider_outages o WHERE p.reason='provider-outage' AND o.channel=p.channel AND o.state='paused'),0)) check_at
      FROM campaign_channel_pauses p WHERE p.resumed_at IS NULL AND p.revision_id IN (SELECT value FROM json_each(?))`).bind(ids),
    handoffCoverage(db, revisionIds),
  ])
  const { config } = platform
  const policy = await boundPolicy(config.deliveryPolicies?.[config.mailProvider ?? 'resend'], config.mailProviderApiKey)
  const perMinute = Math.min(config.emailHandoffsPerMinute, policy?.providerPerMinute ?? Infinity, policy?.carrierPerMinute ?? Infinity)
  const open = new Map<string, ReturnType<typeof describe>>()
  const evidence = coverage.results as HandoffCoverage[]
  const revisions = new Set((steps.results as Step[]).map(row => row.revision))
  for (const row of evidence) revisions.add(row.revision_id)
  for (const id of revisions) {
    const rows = (steps.results as Step[]).filter(row => row.revision === id)
    const holds = (pauses.results as Pause[]).filter(row => row.revision === id)
    const agent = rows.some(row => row.channel === 'email' && row.waiting) ? await scheduledAgent(platform, id) : null
    open.set(id, describe(rows, holds, evidence.filter(row => row.revision_id === id), Boolean(agent && !agent.allowed), perMinute, now))
  }
  return open
}

function describe(steps: Step[], pauses: Pause[], evidence: HandoffCoverage[], unauthorised: boolean, perMinute: number, now: number) {
  const email = steps.filter(row => row.channel === 'email')
  const sum = (rows: Step[], key: 'waiting' | 'leaving' | 'unknown' | 'timed' | 'silent' | 'reapproval' | 'unverified' | 'expired') => rows.reduce((total, row) => total + row[key], 0)
  const waiting = sum(email, 'waiting'), leaving = sum(email, 'leaving'), unknown = sum(email, 'unknown')
  const texts = steps.filter(row => row.channel !== 'email').reduce((total, row) => total + row.waiting + row.leaving + row.unknown, 0)
  const holds = waiting ? pauses.filter(row => row.channel === 'email' && row.reason !== 'reconciliation-authority') : []
  const reasons = new Set(holds.map(row => row.reason))
  if (unauthorised) reasons.add('agent-authority')
  if (sum(email, 'reapproval')) reasons.add('sender-approval-required')
  if (sum(email, 'unverified')) reasons.add('sender-check-ended')
  const lost = unknown > 0 && pauses.some(row => row.channel === 'email' && row.reason === 'reconciliation-authority')
  const restFinished = !waiting && !leaving && !texts

  const settles = unknown && !lost && sum(email, 'timed') === unknown ? Math.max(...email.map(row => row.settles ?? 0)) : null
  const change = !unknown ? null : lost ? 'when_mail_account_is_restored' : settles !== null ? 'until_unknown_settles_by'
    : sum(email, 'silent') === unknown ? 'no' : 'only_on_provider_report'

  const deadline = Math.max(...email.map(row => row.waiting ? row.deadline ?? 0 : 0), 0)
  const person = [...reasons].some(needsPerson)
  let look: number | null = null
  if (waiting && person) look = nextLook(deadline, now)
  else if (waiting) {
    // The first step still under way decides. Its later copies follow at the sending pace.
    const turns = email.filter(row => row.waiting).map(row => Math.max(row.estimate ?? 0, Math.max(row.due ?? 0, now) + Math.ceil(row.waiting * minute / perMinute)))
    const checks = holds.map(row => row.check_at)
    look = nextLook(Math.min(Math.max(Math.min(...turns), ...checks), deadline), now)
  } else if (leaving) look = nextLook(Math.max(...email.map(row => row.lease ?? 0)), now)
  else if (settles !== null) look = nextLook(settles, now)

  const copies = (count: number) => `${count} ${count === 1 ? 'copy' : 'copies'}`
  const says: string[] = [], expired = sum(email, 'expired')
  if (restFinished) says.push('No copies are queued or leaving.')
  if (expired) says.push(`${copies(expired)} ${expired === 1 ? 'was' : 'were'} never sent, because the send-by time came first. ${expired === 1 ? 'That reader' : 'Those readers'} did not get this issue, and Mango does not send it to them later. Tell the owner.`)
  if (waiting) says.push(`${copies(waiting)} ${waiting === 1 ? 'is' : 'are'} still queued. Mango checks permission again before sending.`)
  if (waiting && person) says.push(`Nothing moves until a person acts. Look again once they have, or at look_again_at, when the send window has closed and waiting copies end unsent.`)
  if (leaving) says.push(`${copies(leaving)} ${leaving === 1 ? 'is' : 'are'} being handed to the mail provider now.`)
  if (texts) says.push(`${texts} text ${texts === 1 ? 'message is' : 'messages are'} still open. This report counts email.`)
  const outcome_gaps = evidence.reduce((total, row) => total + row.outcome_gaps, 0)
  const outcomes_complete = !outcome_gaps && evidence.every(row => row.intact)
  // Expiry moves a copy from handoff-unknown to failed. Preserve the uncertainty in both views.
  const lookupEnded = email.some(row => row.lookup_ended)
  const awaitingReport = email.some(row => row.awaiting_report)
  if (awaitingReport) says.push('At least one recorded handoff still lacks a delivery result. Acceptance alone cannot confirm delivery.')
  if (unknown) {
    says.push(`${copies(unknown)} ${unknown === 1 ? 'has' : 'have'} an unclear handoff. ${unknown === 1 ? 'It' : 'Each'} may have arrived, and Mango never sends ${unknown === 1 ? 'it' : 'them'} again.`)
    says.push(change === 'until_unknown_settles_by' ? `Mango looks for evidence until ${iso(settles)}. Unresolved copies then count as failed with outcome_unconfirmed.`
      : change === 'no' ? 'The relay gives no later answer. Stop checking for that reply. Its outcome stays unknown.'
      : change === 'when_mail_account_is_restored' ? 'The original account is disconnected. Mango cannot check through another account.'
      : 'A matching signed provider report can still settle a handoff. There is no fixed deadline.')
  }
  if (lookupEnded) {
    says.push('Each copy with an expired lookup counts once in failed as outcome_unconfirmed. It may have arrived.')
  }
  if (email.some(row => row.other_failure)) {
    says.push('Check failure_reasons with campaign_id. Report a refused copy only for provider_refused. Leave missing reasons unknown.')
  }
  if (!outcomes_complete) {
    says.push(outcome_gaps ? `Provider handoff records are incomplete for ${copies(outcome_gaps)}.` : 'Mango cannot verify handoff coverage for the full approved audience.')
    if (leaving) says.push('Check again after the current handoffs finish.')
    says.push('Keep confirmed deliveries. A gap adds no copies or failures. Check the original provider’s records with the owner. Keep erased readers anonymous.')
    if (!unknown && !lookupEnded) says.push('If delivery is uncertain, the copy may have arrived.')
  } else if (restFinished && evidence.length && !evidence.some(row => row.attempts)) {
    says.push('No email handoff attempt was recorded.')
  }
  if (unknown || lookupEnded || !outcomes_complete) {
    if (outcomes_complete) says.push('Tell the owner what remains unknown.')
    says.push('Do not count uncertainty as delivery or refusal. Do not resend.')
  }
  if (look !== null && unknown) says.push(`Read this revision again at ${iso(look)}.`)
  if (restFinished && look === null) {
    if (change !== 'no') says.push('No timed check is due.')
    if (lost) says.push('Read this revision again if the owner confirms the original account is back or matching provider evidence arrives.')
    else if (change === 'only_on_provider_report' || lookupEnded || !outcomes_complete || awaitingReport) {
      says.push('Read this revision again if matching provider evidence arrives.')
    }
  }
  return {
    copies_waiting: waiting, copies_leaving: leaving, copies_unknown: unknown, ...(texts ? { text_messages_open: texts } : {}),
    ...(evidence.length ? { outcome_gaps, outcomes_complete } : {}),
    rest_finished: restFinished, unknown_can_change: change, unknown_settles_by: iso(settles),
    waiting_on: [...reasons].map(code => ({ code, says: waitWords(code) })),
    look_again_at: iso(look), says: says.join(' '),
  }
}
