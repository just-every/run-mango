import type { Platform } from '@/core/shared/platform'
import type { LifecycleRepository } from '../lifecycle/repository'
import type { IssueCommitment } from '../lifecycle/issue-commitment'
import { digestJson } from '../lifecycle/digest'
import { admitted, installationValues } from '../lifecycle/schedule-authority'
import { messageRendererVersion } from '../campaigns/message-content'
import { campaignApprovalPolicy } from '../auth/campaign-approval-policy'
import { installationDormancyPolicy } from '../audience/dormancy-policy'
import { openTrackingSettings } from '../insights/open-tracking'
import { loadAnalyticsPolicy } from '../settings/analytics-settings'
import { loadSenderSettings } from '../settings/sender-persistence'
import { graphSchema } from './graph'
import { readDraft } from './drafts'
import { customerReasons, type CustomerReason } from './customer-reasons'
import { validCustomerNodes } from './customer-authority'
import { hour, keyOf } from './customer-triggers'
import { sameManager } from './welcome-authority'
import { stageMessages } from './welcome-activation'
import { day, emails, type checkWelcome } from './welcome-plan'

export const serviceNote = 'This is a service message, so it also goes to people who left our newsletter. The unsubscribe link below stops these messages too.'
const footer = (reason?: CustomerReason) => reason && (reason.kind === 'service' ? `${reason.shown} ${serviceNote}` : reason.shown)

/** The saved draft, the owner's reason it relies on, and everything that
 * would have to hold for it to run. Reserves and enrols nothing. */
export async function customerPlan(platform: Platform, id: string, contacts: number, clicks: boolean) {
  const db = platform.database.$client, saved = await readDraft(db, id)
  const graph = saved && graphSchema.safeParse(JSON.parse(saved.graph_json))
  const rules = graph?.data?.customer
  if (!saved || !graph?.success || !rules) return
  const key = keyOf(rules.trigger), reasons = await customerReasons(platform)
  const reason = reasons.find(item => item.id === rules.reasonId)
  let messages
  try { messages = emails(graph.data, footer(reason)) } catch { return }
  if (!messages) return
  let hours = 0
  const steps = messages.map(message => ({ ...message, wait: message.delay, delay: hours += message.delay }))
  const [sender, opens, analytics, dormancy, policy, edit, run] = await Promise.all([
    loadSenderSettings(platform), openTrackingSettings(db), loadAnalyticsPolicy(db), installationDormancyPolicy(db),
    campaignApprovalPolicy(db), db.prepare('SELECT 1 FROM welcome_edits WHERE previous_id=?').bind(id).first(),
    db.prepare('SELECT version,state,review_digest,started_at,enroll_until,ends_at FROM customer_flow_runs WHERE revision_id=?').bind(id)
      .first<{ version: number; state: string; review_digest: string; started_at: number; enroll_until: number; ends_at: number }>(),
  ])
  const limit = reason?.limits, exposure = contacts * steps.length
  const amount = limit ? exposure * 6 * limit.usdCentsPerAttempt : null
  const digest = await digestJson([messageRendererVersion, saved.stamp, steps, sender, opens, analytics, dormancy, reason ?? null,
    platform.config.mailProvider ?? null, contacts, clicks, platform.config.allowedLinkHosts])
  const version = run?.version ?? 0, blockers: string[] = []
  if (!reason || reason.state === 'withdrawn') blockers.push(rules.reasonId ? 'reason_withdrawn' : 'owner_reason_required')
  else if (reason.state !== 'usable') blockers.push(reason.state === 'stopped' ? 'business_stopped' : 'reason_connection_changed')
  if (reason && !reason.triggers.includes(key)) blockers.push('reason_does_not_cover_trigger')
  if (limit && contacts > limit.maxContacts) blockers.push('contact_limit')
  if (clicks && limit && !limit.allowClicks) blockers.push('tracking_not_delegated')
  if (policy.enabled) blockers.push('campaign.separate-approval')
  if (edit) blockers.push('superseded')
  if (run && run.state !== 'paused') blockers.push(run.state)
  if (run && run.review_digest !== digest) blockers.push('activation_changed')
  const now = Date.now(), enrollUntil = run?.enroll_until ?? now + rules.enrollDays * day
  const review = { revision_id: id, max_contacts: contacts, tracking_enabled: clicks, version, review_digest: await digestJson([digest, version]) }
  return { saved, name: graph.data.name, rules, key, reason, usable: reasons.filter(item => item.state === 'usable' && item.triggers.includes(key)),
    messages: steps, sender, opens, analytics, dormancy, blockers, digest, exposure, amount, review, provider: platform.config.mailProvider,
    startedAt: run?.started_at ?? now, enrollUntil, endsAt: run?.ends_at ?? enrollUntil + (hours + rules.sendWithinHours) * hour,
    step: { category: reason?.kind === 'service' ? 'customer-service' : 'customer-marketing', audience: 'Customers: ' + key,
      why: `Because of ${key}, under reason ${reason?.id ?? 'not recorded'}`, windowMs: rules.sendWithinHours * hour } }
}
export type CustomerPlan = NonNullable<Awaited<ReturnType<typeof customerPlan>>>

export async function activateCustomerFlow(platform: Platform, repository: LifecycleRepository, plan: CustomerPlan,
  nodes: Awaited<ReturnType<typeof checkWelcome>>, agent: IssueCommitment, sponsor: string) {
  const db = platform.database.$client, now = Date.now(), { reason, endsAt, enrollUntil } = plan
  const { revision_id: id, version, max_contacts } = plan.review
  if (!reason || plan.blockers.length || nodes.some(node => node.blockers.length)) return false
  const generation = await db.prepare('SELECT generation FROM audience_source_authority WHERE id=1').first<number>('generation')
  if (generation === null) return false
  const authority = `EXISTS (SELECT 1 FROM agent_door_audit d
    JOIN customer_reasons reason ON reason.id=?
    ${admitted('running', 'activate')}
    AND d.id=? AND d.agent=? AND a.sponsor=? AND json_extract(d.row,'$.resource.id')=?
    AND reason.withdrawn_at IS NULL AND reason.business=membership.business
    AND COALESCE((SELECT generation FROM open_tracking_settings WHERE id=1),0)=?
    AND EXISTS(SELECT 1 FROM flow_draft_revisions WHERE id=? AND graph_json=?)
    AND NOT EXISTS(SELECT 1 FROM welcome_edits WHERE previous_id=?)
    ${version ? `AND ${sameManager} AND ${validCustomerNodes}` : ''})`
  const proof = [reason.id, ...installationValues(platform.agentInstallation), agent.executionId, agent.id, sponsor, id,
    plan.opens.generation, id, plan.saved.graph_json, id]
  const batch = [version
    ? db.prepare(`UPDATE customer_flow_runs AS w SET decision_id=?,version=version+1,state='live'
        WHERE revision_id=? AND version=? AND state='paused' AND review_digest=? AND ends_at>? AND ${authority}`)
        .bind(agent.executionId, id, version, plan.digest, now, ...proof)
    : db.prepare(`INSERT INTO customer_flow_runs(revision_id,decision_id,reason_id,trigger_key,review_digest,state,version,
        max_contacts,open_generation,started_at,enroll_until,ends_at)
        SELECT ?,?,?,?,?,'live',1,?,?,?,?,? WHERE ${authority}`)
        .bind(id, agent.executionId, reason.id, plan.key, plan.digest, max_contacts, plan.opens.generation, now, enrollUntil, endsAt, ...proof)]
  if (!version && !await stageMessages(platform, repository, plan, nodes, agent, sponsor, batch, generation, now, endsAt,
    { runs: 'customer_flow_runs', nodes: 'customer_flow_nodes', hours: 'due_hours' })) return false
  const detail = { ...plan.review, version: version + 1, decision: agent.executionId, operation: agent.operationId,
    reason: { id: reason.id, kind: reason.kind }, trigger: plan.key, maximumUsdCents: plan.amount, approvedBy: agent.approvedBy }
  batch.push(db.prepare(`INSERT INTO lifecycle_audit_entries
    (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
    SELECT ?,?,'flow',revision_id,?,'agent',?,?,?,? FROM customer_flow_runs WHERE revision_id=? AND decision_id=?`)
    .bind(crypto.randomUUID(), 'customer-flow:' + agent.executionId, version ? 'customer-flow.resumed' : 'customer-flow.activated',
      agent.id, JSON.stringify(detail), now, now, id, agent.executionId))
  try {
    return (await agent.batch(batch))[0].meta.changes > 0
  } catch (error) {
    if (/constraint failed: (customer_flow_runs|customer_flow_nodes)/i.test(String(error))) return false
    throw error
  }
}
