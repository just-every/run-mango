import type { Platform } from '@/core/shared/platform'
import { normalizeAuthoredContent } from '../campaigns/authoring-content'
import { newsletterInclusionRuleJson } from '../campaigns/create-draft'
import { messageRendererVersion } from '../campaigns/message-content'
import { campaignApprovalPolicy } from '../auth/campaign-approval-policy'
import { installationDormancyPolicy } from '../audience/dormancy-policy'
import { openTrackingSettings } from '../insights/open-tracking'
import { loadAnalyticsPolicy } from '../settings/analytics-settings'
import { loadSenderSettings } from '../settings/sender-persistence'
import { digestJson } from '../lifecycle/digest'
import { runApprovalChecks } from '../lifecycle/checks'
import type { LifecycleRepository } from '../lifecycle/repository'
import type { CampaignRevisionSnapshot } from '../lifecycle/types'
import { graphSchema, type FlowGraph } from './graph'
import { readDraft } from './drafts'
import { welcomePath } from './welcome-path'
import { welcomeSettings } from './welcome-settings'
import { cutoffSql, hour, remaining, welcomeWindow, windowMs, type WelcomeClock } from './welcome-window'

function emails(graph: FlowGraph) {
  return welcomePath(graph)?.map(({delay,email}) => {
    const { subject, preheader, html, text } = email
    if (/[\r\n]/.test(subject + preheader) || preheader.length > 250 || html.includes('data-mango-catalog')) throw new Error('Invalid welcome email')
    const content = normalizeAuthoredContent({ emailBody: html })
    if ((content.links?.length ?? 0) > 20) throw new Error('Invalid welcome email')
    const plain = text.trim() ? text + (text.includes('{{physical_address}}') ? '' : '\n\n{{physical_address}}')
      + (text.includes('{{unsubscribe_url}}') ? '' : '\nUnsubscribe ({{unsubscribe_url}})') : content.emailText!
    return { delay, subject, preheader: preheader || subject,
      html: content.emailBody!, text: plain, links: content.links ?? [] }
  })
}

export async function welcomePlan(platform: Platform, id: string, contacts: number, clicks: boolean) {
  const db = platform.database.$client
  const saved = await readDraft(db,id)
  if (!saved) return
  const graph = graphSchema.safeParse(JSON.parse(saved.graph_json))
  if (!graph.success) return
  let messages
  try { messages = emails(graph.data) } catch { return }
  if (!messages) return
  const [settings, sender, opens, analytics, dormancy, policy, edit, run] = await Promise.all([
    welcomeSettings(platform), loadSenderSettings(platform), openTrackingSettings(db), loadAnalyticsPolicy(db),
    installationDormancyPolicy(db), campaignApprovalPolicy(db),
    db.prepare('SELECT 1 FROM welcome_edits WHERE previous_id=?').bind(id).first(),
    db.prepare(`SELECT revision_id,version,state,review_digest,started_at,ends_at,${cutoffSql} cutoff_at FROM welcome_runs w
      WHERE revision_id=? OR state<>'retired' ORDER BY revision_id=? DESC LIMIT 1`).bind(id,id)
      .first<WelcomeClock & {revision_id:string;version:number;review_digest:string}>(),
  ])
  const limit = settings.limits
  const timing = welcomeWindow(messages.map(m=>m.delay),limit?.window)
  const lifetime = timing.last_handoff_hours * hour
  const exposure = contacts * messages.length
  const amount = limit ? exposure * 6 * limit.usdCentsPerAttempt : null
  const digest = await digestJson([messageRendererVersion,saved.stamp,messages,sender,opens,analytics,dormancy,
    settings,contacts,clicks,lifetime,windowMs,newsletterInclusionRuleJson,platform.config.allowedLinkHosts])
  const version = run?.revision_id === id ? run.version : 0
  const blockers: string[] = []
  const clock = version && run ? remaining(run,Date.now()) : null
  if (!timing.cutoff_hours) blockers.push('insufficient_completion_time')
  if (clock && !clock.handoff_remaining_ms) blockers.push('handoff_period_ended')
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
    timing, clock, exposure, amount, review, provider:settings.provider }
}
export type WelcomePlan = NonNullable<Awaited<ReturnType<typeof welcomePlan>>>

export async function checkWelcome(plan: WelcomePlan, platform: Platform, repository: LifecycleRepository) {
  const { sender, messages, review } = plan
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
        replyToEmail:sender.replyToEmail, smsBody:'', smsSender:'', messageCategory:'newsletter',
        audienceRule:'New confirmed newsletter signup', inclusionRuleJson:newsletterInclusionRuleJson,
        exclusionRulesJson:'[]', sourceTypesJson:'[]', dormancyPolicyJson:JSON.stringify(plan.dormancy),
        utmPolicyJson:JSON.stringify(plan.analytics), trackingEnabled:review.tracking_enabled,
        preferenceLinkEnabled:true, lastEditorOperatorId:null, updatedAt:now,
      },
      steps:[{id:crypto.randomUUID(),sequence:1,timezone:'UTC',channel:'email',scheduleMode:'fixed',
        scheduledAt:now,sendByAt:new Date(+now+windowMs),whyThisTime:'Welcome after confirmation or prior handoff'}],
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
