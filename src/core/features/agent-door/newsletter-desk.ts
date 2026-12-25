import type { Runtime, ToolContext, ClassAndFacts } from '../../../vendor/base/agent-door/index.ts'
import { agentDelegation } from '../auth/agent-delegation'
import { decisionPreview, canReview, pendingSchedules, schedulableAudience, schedulePreview, testPreview } from './schedule-preview'
import { createAppServices } from '@/core/app/app'
import type { Platform } from '@/core/shared/platform'
import { subjectTestEnd } from '../campaigns/subject-test'
import { createAuthoringService } from '@/core/features/campaigns/authoring-service'
import { approvalFindingDescription, findingNextStep, frequencyNextStep } from '@/core/features/campaigns/approval-finding-words'
import { createLifecycleServices } from '@/core/features/lifecycle'
import { outsideOffCheck } from '@/core/features/company-mail/approval'
import { askOnce } from '@/core/features/company-mail/ask-once'
import { localScheduleTime } from '@/core/features/lifecycle/schedule'
import { approvalPolicyEnabled } from '../auth/campaign-approval-policy'
import { loadSenderSettings } from '../settings/sender-persistence'
import { postalAddressWait } from '../settings/sender-validation'
import { audienceIdentity } from './issue-audiences.ts'
import { audienceExclusions } from './segment-definition.ts'
import { providerWait } from './mail-readiness'
import { senderCheckEnd } from '../sender-verification/check-end'
import { issueWarning } from './sender-check'

/** The desk actions the agent door's newsletter tools share: the same services the owner's pages call. */
export function newsletterDesk(platform: Platform, runtime: Runtime) {
  const services = createAppServices(platform)
  const { approval, repository } = createLifecycleServices(services.lifecycleRuntime)
  const authoring = createAuthoringService(platform, services.lifecycleRuntime, services.storeService)
  const origin = platform.config.publicBaseUrl.origin
  const senderCheck = () => senderCheckEnd(platform, Date.now())
  async function scheduleRestriction(campaignId: string) {
    const row = await platform.database.$client.prepare(`SELECT ${approvalPolicyEnabled} secondPerson,
      proposal_id IS NOT NULL OR EXISTS(SELECT 1 FROM newsletter_sponsorships WHERE campaign_id=campaigns.id) managed
      FROM campaigns WHERE id=?`).bind(campaignId).first<{secondPerson: number; managed: number}>()
    if (row?.secondPerson) return { check: 'campaign.separate-approval', says: 'A different operator must approve this revision.' }
    if (row?.managed) return { check: 'campaign.managed', says: 'Proposals and sponsored campaigns require native review.' }
  }
  /** The counts behind an audience, why readers were left out, and whether their consent names this sender. */
  async function emailAudience(rules: Omit<Parameters<typeof authoring.audience>[0], 'channels' | 'stepCounts'>) {
    const counts = await authoring.audience({ ...rules, channels: ['email'] }, true)
    return {
      counts: { status: counts.status, candidate_count: counts.candidateCount, excluded_count: counts.excludedCount, eligible_count: counts.eligibleCount },
      exclusions: audienceExclusions('exclusions' in counts ? counts.exclusions : null),
      consent_scope_matches: counts.eligibleCount && 'consentScopeMatches' in counts ? counts.consentScopeMatches ?? null : null,
    }
  }
  return {
    services, approval, repository, scheduleRestriction,
    senderCheck,
    emailAudience,
    welcomeDecision: (ctx: ToolContext, classes: ClassAndFacts[], kind: string) =>
      decisionPreview(runtime,ctx,classes,'flows:activate','mango.flows.activate',kind,true),
    issueDecision: (ctx: ToolContext, recipients: number) => schedulePreview(runtime, ctx, '', recipients, false, false),
    canReview: (ctx: ToolContext, reviewers: string[]) => canReview(runtime, ctx, reviewers),
    loadSender: () => loadSenderSettings(platform),
    authoring,
    reviewUrl: (campaignId: string) => `${origin}/app/campaigns/${campaignId}/review`,
    issueUrl: (campaignId: string) => `${origin}/app/campaigns/${campaignId}`,
    scheduledUrl: (campaignId: string) => `${origin}/app/campaigns/${campaignId}/scheduled`,
    /** The results page, opened at the readers whose copy was never sent. */
    unsentUrl: (campaignId: string) => `${origin}/app/campaigns/${campaignId}/scheduled?recipients=unsent`,
    /** Runs the draft's approval checks, as saving it on the review page does, and says what stops a send. */
    async review(campaignId: string, ctx: ToolContext, receiptId?: string) {
      const editable = await services.campaignService.campaignDetail(campaignId, true)
      if (!editable?.revision) return null
      const { revision } = editable
      const receipts = editable.draftReceipts ?? []
      if (receiptId && !receipts.some(r => r.id === receiptId && r.saved_at === revision.updatedAt.getTime() && r.status === 'unchanged')) {
        return { note: 'The issue changed after saving. Review the current draft again.' }
      }
      const base = {
        campaign_id: campaignId, name: revision.name, state: editable.campaign.state,
        tracking_enabled: revision.trackingEnabled, review_url: `${origin}/app/campaigns/${campaignId}/review`,
      }
      const evidence = receiptId ? {} : { draft_receipts: receipts }
      const unavailable = { ...base, ready_to_approve: false, ready_to_schedule: false, checks_passed: 0, blockers: [], advisories: [] }
      if (revision.state !== 'draft') return {
        ...unavailable, ...evidence, revision_id: revision.id,
        message: { subject: revision.emailSubject, preheader: revision.preheader, body_html: revision.emailBody },
        note: 'This campaign is no longer a draft. message is its saved text, to read, copy or keep. No check ran now, so ready_to_approve and checks_passed say nothing about it. Read mango.newsletter.report with campaign_id for outcomes.',
      }
      const step = editable.steps.length === 1 ? editable.steps[0] : undefined
      const [newsletterZone, identity, restriction, choice, provider, preview] = await Promise.all([
        authoring.newsletterZone(),
        audienceIdentity(platform.database.$client, ctx.agent.id, revision.draftAudienceId, revision),
        scheduleRestriction(campaignId),
        agentDelegation(ctx.db),
        providerWait(platform),
        approval.preview({ campaignId, revisionId: revision.id, savedAt: revision.updatedAt.getTime(), issueReview: true }),
      ])
      if (preview.kind !== 'preview') return { ...unavailable, note: 'The draft changed while it was checked. Review it again.' }
      // For a single email the counts and digest must come from the very same
      // population. Unscheduled and mixed-channel drafts still need a separate
      // email estimate because their approval checks cover different channels.
      const { counts, exclusions } = step?.channel !== 'email' ? await emailAudience({ ...revision, campaignId })
        : preview.blockers.some(check => check.kind === 'audience.recheck')
          ? { counts: { status: 'stale', candidate_count: null, excluded_count: null, eligible_count: null }, exclusions: null }
          : {
              counts: {
                status: preview.sourceStatus, candidate_count: preview.candidateCount, eligible_count: preview.eligibleCount,
                excluded_count: preview.candidateCount === null || preview.eligibleCount === null
                  ? null : preview.candidateCount - preview.eligibleCount,
              },
              exclusions: audienceExclusions(preview.exclusions),
            }
      const senderChanged = preview.checks.some(check => check.kind === 'message.email-configured-identity' && check.blocking && check.detail !== postalAddressWait)
      const sending = preview.checks.find(check => check.sendingTime)?.sendingTime
      const nextStep = (check: { kind: string; detail: string }) => {
        if (provider && (check.kind.startsWith('mail.') || check.kind === 'message.email-sender' || check.kind === 'message.email-authentication')) return provider.ask_owner
        if (check.kind === 'message.email-consent-scope') return `Narrow the audience to readers who agreed to “${revision.senderName}”. If the sender name changed after they signed up, `
          + 'ask the owner to restore the earlier name in Settings → Sender identity and repeat the inbox check, then save a new draft. Signing up again changes nothing for someone already subscribed, and consent already given is never relabelled.'
        if (senderChanged && ['message.email-configured-identity', 'message.email-sender', 'message.email-authentication'].includes(check.kind)) return 'This draft keeps the sender it was first saved with, which is no longer the one in Settings. '
          + 'Save the issue as a new draft without campaign_id, then discard this one.'
        if (check.kind === 'audience.eligible' && !editable.steps.length && counts.eligible_count) return `This check waits for a send time. ${counts.eligible_count} ${counts.eligible_count === 1 ? 'reader' : 'readers'} could receive it now. Save the draft again with campaign_id and send_at.`
        if (check.kind === 'audience.eligible' && !frequencyNextStep(check.detail)) return 'Nobody in this audience can receive it yet. audience_exclusions says why readers were left out. '
          + (exclusions?.some(item => item.reason === 'dormant') ? 'Dormant readers showed no click, order or new consent for longer than the company allows. If the owner wants to write to them all the same, '
            + 'they switch off “Exclude dormant contacts by default” in Settings → Audience inactivity default; then save the issue as a new draft without campaign_id. Nobody who unsubscribed comes back by it. Otherwise share' : 'Share')
          + ' a published signup page and wait for readers to confirm, or choose another audience. A list that is still in another tool comes in with mango.data.import_plan.'
        if ((check.kind === 'company-mail.pace' || check.kind === 'schedule.pace') && sending) return `The send-by time stays as it is until you change it. Tell the owner that this letter takes about ${sending.takes_about} and that whoever still waits at the send-by time gets none. `
          + `With their yes, save it again with the same send_at and send_by ${sending.feasible_send_by} (${sending.time_zone}) or later.`
          + (sending.not_known_yet ? ` Or review again later: Mango asks Run Edit Run about ten people a minute, and those who confirmed a subscription go faster.` : '')
        return findingNextStep(check.kind, check.detail)
      }
      const findings = (kind: (check: { status: string; blocking: boolean }) => boolean) => preview.checks.filter(kind)
        // The staff finding can quote individual readers' recorded consent scopes.
        .map(check => ({ check: check.kind, says: check.kind === 'message.email-consent-scope'
          ? `The selected audience lacks matching consent for this sender and category. Some readers did not agree to hear from “${revision.senderName}” about “${revision.messageCategory}”. Narrow the audience before approval.`
          : approvalFindingDescription(check), ...(check.blocking ? { next_step: nextStep(check) } : {}) }))
      const blockers = findings(check => check.blocking)
      // Mail checks run per email step, so a draft with no send time would hide what only the owner can clear.
      if (!step && provider) blockers.push({ check: provider.needs, says: 'No newsletter can leave this installation yet.', next_step: provider.ask_owner })
      const switchOff = blockers.find(blocker => blocker.check === outsideOffCheck)
      const ownerRequest = switchOff && await askOnce(platform.database)
      if (switchOff && ownerRequest) switchOff.next_step = ownerRequest.next
      if (restriction) blockers.push({ ...restriction, next_step: 'Leave this issue on the Decision Desk for an operator.' })
      if (step && step.sendByAt.getTime() <= Date.now()) blockers.push({ check: 'send_by_expired',
        says: 'The send window has closed.', next_step: 'Propose a new send_at and review the draft again.' })
      // Retrospective review is optional for ordinary mail. A send-only
      // caller can still request the original pre-send path.
      const delegated = !!revision.subjectTest || (choice.retrospective &&
        (!ctx.scopes.includes('campaigns:send') || ctx.scopes.includes('campaigns:delegate')))
      const [policy, pending] = await Promise.all([
        schedulePreview(runtime, ctx, campaignId, counts.eligible_count, delegated, delegated && choice.retrospective,
          revision.subjectTest ? choice.subjectTests : choice.retrospective),
        pendingSchedules(ctx, revision.id, preview.issueReviewDigest),
      ])
      const nativeReady = blockers.length === 0
      if (policy.reviewer_available === false) blockers.push({ check: 'reviewer_unavailable',
        says: 'No designated reviewer can act at the owner door.', next_step: 'Ask the Business to designate the sponsor as a reviewer.' })
      if (revision.subjectTest && !choice.subjectTests) blockers.push({ check: 'delegation_disabled',
        says: 'The owner has not delegated subject tests.', next_step: 'Use native approval or ask the owner to enable tests in Settings.' })
      if (!['autonomous', 'review', 'approval'].includes(policy.disposition)) blockers.push({ check: policy.disposition,
        ...(policy.disposition === 'paired_business_required'
          ? { says: 'An agent can schedule an issue only through a paired Business.', next_step: 'Ask the owner to review and schedule this issue in Mango. No Business is needed for that.' }
          : { says: 'Current company authority does not allow scheduling.', next_step: 'Check the Business policy and limits at /agents.' }) })
      const canSchedule = editable.campaign.state === 'draft' && editable.campaign.activeRevisionId === revision.id
        && schedulableAudience(revision.draftAudienceId, revision)
        && identity.id === revision.draftAudienceId && step?.channel === 'email' && step.scheduleMode === 'fixed'
      const ready = canSchedule && blockers.length === 0
      // Read after the preview above, which inspected the sender.
      const check = await senderCheck()
      const warning = step?.channel === 'email' ? issueWarning(check, step.scheduledAt.toISOString(), step.sendByAt.toISOString()) : null
      const test = revision.subjectTest && testPreview(revision.subjectTest, counts.eligible_count)
      return { ...base, ...evidence, delegation_id: choice.id, authority: { ...policy, ...pending,
        can_request_now: ready && policy.scope_present, subject_tests_enabled: choice.subjectTests,
        retrospective_enabled: choice.retrospective },
        subject_test: test ? {
          ...test,
          audience_sufficient: test.sample === null ? null : test.sample >= test.subjects.length,
          minimum_eligible: Math.ceil(100 * test.subjects.length / test.audiencePercent),
          default_subject: test.subjects[test.defaultVariant],
          cutoff_if_approved_now: step?.channel === 'email' && step.scheduleMode === 'fixed'
            ? new Date(subjectTestEnd(test, step.scheduledAt, preview.asOf)).toISOString() : null,
          winner_rule: 'Count each accepted test recipient with a tracked, non-automated click before cutoff once. The highest rate wins if it reaches minimumClickPercent. Use the default for a tie, any subject without handoffs or a missed threshold.',
        } : null,
        review_digest: preview.issueReviewDigest, open_tracking_enabled: preview.openTracking,
        scheduled_at: step?.scheduledAt.toISOString() ?? null, send_by: step?.sendByAt.toISOString() ?? null,
        // A step keeps the zone it was timed in, which can be older than the newsletter's current one.
        local_schedule: step ? { time_zone: step.timezone, send_at: localScheduleTime(step.scheduledAt, step.timezone),
          send_by: localScheduleTime(step.sendByAt, step.timezone) } : null,
        ...(sending ? { sending_time: sending } : {}),
        newsletter_time_zone: newsletterZone,
        sender_check: { ...check, warning },
        revision_id: revision.id, saved_at: revision.updatedAt.getTime(), subject: revision.emailSubject, sender_name: revision.senderName,
        postal_address_present: Boolean(revision.physicalAddress.trim()),
        audience: { ...identity, selection_recorded: revision.draftAudienceId !== null, ...counts },
        audience_exclusions: exclusions,
        ready_to_approve: nativeReady, ready_to_schedule: ready,
        checks_passed: preview.checks.filter(check => check.status === 'passed' && !check.blocking).length,
        eligible_recipients: step?.channel === 'email' ? counts.eligible_count : preview.eligibleCount, blockers, advisories: findings(check => !check.blocking && check.status !== 'passed'),
        ...(ownerRequest ? { owner_request: ownerRequest } : {}),
        note: pending.pending_approvals ? 'Check pending requests at /agents. Approval can start scheduling immediately. Do not submit another request.'
          : blockers.length ? 'Clear the blockers and review again before scheduling.'
          : canSchedule
            ? `${warning ? `${warning} ` : ''}Use ${policy.tool} with ${policy.required_scope} to request scheduling. This preview reserved nothing.`
            : 'Agent scheduling needs an explicit audience and one fixed email step. The owner can review this issue on the Decision Desk.' }
    },
  }
}
export type NewsletterDesk = ReturnType<typeof newsletterDesk>
