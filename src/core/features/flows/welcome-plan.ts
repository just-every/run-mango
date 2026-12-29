import type { Platform } from '@/core/shared/platform'
import { htmlToText, normalizeAuthoredContent } from '../campaigns/authoring-content'
import { newsletterInclusionRuleJson } from '../campaigns/create-draft'
import { messageRendererVersion } from '../campaigns/message-content'
import { campaignApprovalPolicy } from '../auth/campaign-approval-policy'
import { installationDormancyPolicy } from '../audience/dormancy-policy'
import { openTrackingSettings } from '../insights/open-tracking'
import { loadAnalyticsPolicy } from '../settings/analytics-settings'
import { loadSenderSettings } from '../settings/sender-persistence'
import { digestJson } from '../lifecycle/digest'
import { welcomeWindowMs as windowMs } from '../lifecycle/flow-revisions'
import { runApprovalChecks } from '../lifecycle/checks'
import type { LifecycleRepository } from '../lifecycle/repository'
import type { CampaignRevisionSnapshot } from '../lifecycle/types'
import { escapeHtml } from '../campaigns/email-html-policy'
import { flowDraftLimits, graphSchema, validateGraph, type FlowGraph } from './graph'
import { readDraft } from './drafts'
import { flowStarters } from './starters'
import { welcomeSettings } from './welcome-settings'

export const day = 86400000
// A delegation saved without a number of days was given for 30.
export const usualRunDays = 30
export { windowMs }
export const mostEmails = 10

// Interpret the saved edges, never array order or a human label. Other
// native and imported graphs remain editable but cannot run through here.
// A customer flow uses the same line, may wait before its first message and
// up to a year between messages, and ends each message with the owner's sentence.
export function emails(graph: FlowGraph, footer?: string) {
  const customer = graph.customer
  if ((!customer && graph.trigger !== flowStarters[0].graph.trigger) || graph.goalEvent || graph.relevanceDays
    || validateGraph(graph).length) return
  const longest = customer ? flowDraftLimits.delayHours : 168
  const nodes = new Map(graph.nodes.map(node => [node.id,node]))
  let node = graph.nodes.find(n => n.kind === 'trigger')
  const result = []
  while (node && node.next.length === 1 && result.length < mostEmails) {
    let delay = 0
    node = nodes.get(node.next[0])
    if (result.length || (customer && node?.kind === 'delay')) {
      if (node?.kind !== 'delay' || !node.delayHours || (result.length && node.delayHours < 24) || node.delayHours > longest) return
      delay = node.delayHours
      node = node.next.length === 1 ? nodes.get(node.next[0]) : undefined
    }
    if (node?.kind !== 'email' || !node.email) return
    const { subject, preheader } = node.email
    const html = footer ? `${node.email.html}<p>${escapeHtml(footer)}</p>` : node.email.html
    const text = footer && node.email.text.trim() ? `${node.email.text}\n\n${footer}` : node.email.text
    if (/[\r\n]/.test(subject + preheader) || preheader.length > 250 || html.includes('data-mango-catalog')) return
    const content = normalizeAuthoredContent({ emailBody: html })
    if ((content.links?.length ?? 0) > 20) return
    // An empty text field leaves no saved part to identify its layout. Its
    // fallback is part of the activation digest checked on resume.
    const plain = text.trim() ? text + (text.includes('{{physical_address}}') ? '' : '\n\n{{physical_address}}')
      + (text.includes('{{unsubscribe_url}}') ? '' : '\nUnsubscribe ({{unsubscribe_url}})') : htmlToText(content.emailBody!, 'legacy')
    result.push({ delay, subject, preheader: preheader || subject,
      html: content.emailBody!, text: plain, links: content.links ?? [] })
    if (node.next.length === 1 && nodes.get(node.next[0])?.kind === 'exit') return result
  }
}

export async function welcomePlan(platform: Platform, id: string, contacts: number, clicks: boolean) {
  const db = platform.database.$client
  const saved = await readDraft(db,id)
  if (!saved) return
  const graph = graphSchema.safeParse(JSON.parse(saved.graph_json))
  if (!graph.success || graph.data.customer) return
  let messages
  try { messages = emails(graph.data) } catch { return }
  if (!messages) return
  const [settings, sender, opens, analytics, dormancy, policy, edit, run] = await Promise.all([
    welcomeSettings(platform), loadSenderSettings(platform), openTrackingSettings(db), loadAnalyticsPolicy(db),
    installationDormancyPolicy(db), campaignApprovalPolicy(db),
    db.prepare('SELECT 1 FROM welcome_edits WHERE previous_id=?').bind(id).first(),
    db.prepare(`SELECT revision_id,version,state,review_digest,ends_at FROM welcome_runs
      WHERE revision_id=? OR state<>'retired' ORDER BY revision_id=? DESC LIMIT 1`).bind(id,id)
      .first<{revision_id:string;version:number;state:string;review_digest:string;ends_at:number}>(),
  ])
  const limit = settings.limits
  const exposure = contacts * messages.length, lifetime = (limit?.runDays ?? usualRunDays) * day
  const amount = limit ? exposure * 6 * limit.usdCentsPerAttempt : null
  const digest = await digestJson([messageRendererVersion,saved.stamp,messages,sender,opens,analytics,dormancy,
    settings,contacts,clicks,lifetime,windowMs,newsletterInclusionRuleJson,platform.config.allowedLinkHosts])
  const version = run?.revision_id === id ? run.version : 0
  const blockers: string[] = []
  if (!limit) blockers.push('owner_delegation_required')
  if (limit && contacts > limit.maxContacts) blockers.push('contact_limit')
  if (clicks && !limit?.allowClicks) blockers.push('tracking_not_delegated')
  if (policy.enabled) blockers.push('campaign.separate-approval')
  if (edit) blockers.push('superseded')
  if (run && (!version || run.state !== 'paused')) blockers.push(version ? run.state : 'welcome_in_use')
  if (version && run?.review_digest !== digest) blockers.push('activation_changed')
  const review = { revision_id:id, max_contacts:contacts, tracking_enabled:clicks, version,
    review_digest:await digestJson([digest,version]) }
  return { saved, name:graph.data.name, messages, sender, opens, analytics, dormancy, settings, blockers, digest,
    exposure, amount, review, lifetime, provider:settings.provider, endsAt:version ? run!.ends_at : Date.now() + lifetime,
    step:{ category:'newsletter', audience:'New confirmed newsletter signup', why:'Welcome after confirmation or prior handoff', windowMs } }
}
export type WelcomePlan = NonNullable<Awaited<ReturnType<typeof welcomePlan>>>

/** Both kinds of flow freeze and check each message the same way. */
export type CheckedPlan = Pick<WelcomePlan,'name'|'sender'|'messages'|'review'|'dormancy'|'analytics'|'step'>
export async function checkWelcome(plan: CheckedPlan, platform: Platform, repository: LifecycleRepository) {
  const { sender, messages, review, step } = plan
  const now = new Date()
  const nodes = []
  for (const [index, message] of messages.entries()) {
    const campaignId = crypto.randomUUID(), id = crypto.randomUUID()
    const snapshot: CampaignRevisionSnapshot = {
      campaign: {id:campaignId,state:'draft',activeRevisionId:id,updatedAt:now},
      revision: {
        id, campaignId, version:1, name:plan.name + ' · ' + (index+1), state:'draft',
        emailSubject:message.subject, preheader:message.preheader, emailBody:message.html, emailText:message.text,
        fromEmail:sender.fromEmail, senderName:sender.displayName, physicalAddress:sender.physicalAddress,
        replyToEmail:sender.replyToEmail, smsBody:'', smsSender:'', messageCategory:step.category,
        audienceRule:step.audience, inclusionRuleJson:newsletterInclusionRuleJson,
        exclusionRulesJson:'[]', sourceTypesJson:'[]', dormancyPolicyJson:JSON.stringify(plan.dormancy),
        utmPolicyJson:JSON.stringify(plan.analytics), trackingEnabled:review.tracking_enabled,
        preferenceLinkEnabled:true, lastEditorOperatorId:null, updatedAt:now,
      },
      steps:[{id:crypto.randomUUID(),sequence:1,timezone:'UTC',channel:'email',scheduleMode:'fixed',
        scheduledAt:now,sendByAt:new Date(+now+step.windowMs),whyThisTime:step.why}],
      links:message.links.map((link,i) => ({...link,id:crypto.randomUUID(),sequence:i+1})),
    }
    const checked = await runApprovalChecks({snapshot, candidates:[], platform, repository, now, recipientLocalSchedule:new Map()})
    const blockers = checked.checks.filter(check => check.blocking).map(check => check.kind)
    if (!checked.senderLease) blockers.push('sender_evidence_missing')
    nodes.push({ snapshot, delay:message.delay, blockers, lease:checked.senderLease,
      reconciliation:checked.mailCapabilities.reconciliationWindowMs })
  }
  return nodes
}
