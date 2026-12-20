import { createAppServices } from '@/core/app/app'
import type { Platform } from '@/core/shared/platform'
import { createAuthoringService } from '@/core/features/campaigns/authoring-service'
import { approvalFindingDescription, findingNextStep } from '@/core/features/campaigns/approval-finding-words'
import { createLifecycleServices } from '@/core/features/lifecycle'
import { approvalPolicyEnabled } from '../auth/campaign-approval-policy'
import { loadSenderSettings } from '../settings/sender-persistence'
import { audienceIdentity } from './issue-audiences.ts'

/** The desk actions the agent door's newsletter tools share: the same services the owner's pages call. */
export function newsletterDesk(platform: Platform) {
  const services = createAppServices(platform)
  const { approval, repository } = createLifecycleServices(services.lifecycleRuntime)
  const authoring = createAuthoringService(platform, services.lifecycleRuntime, services.storeService)
  const origin = platform.config.publicBaseUrl.origin
  async function scheduleRestriction(campaignId: string) {
    const row = await platform.database.$client.prepare(`SELECT ${approvalPolicyEnabled} secondPerson,
      proposal_id IS NOT NULL OR EXISTS(SELECT 1 FROM newsletter_sponsorships WHERE campaign_id=campaigns.id) managed
      FROM campaigns WHERE id=?`).bind(campaignId).first<{secondPerson: number; managed: number}>()
    if (row?.secondPerson) return { check: 'campaign.separate-approval', says: 'A different operator must approve this revision.' }
    if (row?.managed) return { check: 'campaign.managed', says: 'Proposals and sponsored campaigns require native review.' }
  }
  async function emailAudience(rules: Omit<Parameters<typeof authoring.audience>[0], 'channels' | 'stepCounts'>) {
    const counts = await authoring.audience({ ...rules, channels: ['email'] })
    return { status: counts.status, candidate_count: counts.candidateCount, excluded_count: counts.excludedCount, eligible_count: counts.eligibleCount }
  }
  return {
    services, approval, repository, scheduleRestriction,
    emailAudience,
    loadSender: () => loadSenderSettings(platform),
    authoring,
    reviewUrl: (campaignId: string) => `${origin}/app/campaigns/${campaignId}/review`,
    /** Runs the draft's approval checks, as saving it on the review page does, and says what stops a send. */
    async review(campaignId: string, receiptId?: string) {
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
        note: 'This campaign is no longer a draft. Read mango.newsletter.report with campaign_id for outcomes.',
      }
      const step = editable.steps.length === 1 ? editable.steps[0] : undefined
      const [identity, restriction, preview] = await Promise.all([
        audienceIdentity(platform.database.$client, revision.draftAudienceId, revision),
        scheduleRestriction(campaignId),
        approval.preview({ campaignId, revisionId: revision.id, savedAt: revision.updatedAt.getTime(), issueReview: true }),
      ])
      if (preview.kind !== 'preview') return { ...unavailable, note: 'The draft changed while it was checked. Review it again.' }
      // For a single email the counts and digest must come from the very same
      // population. Unscheduled and mixed-channel drafts still need a separate
      // email estimate because their approval checks cover different channels.
      const counts = step?.channel !== 'email' ? await emailAudience({ ...revision, campaignId })
        : preview.blockers.some(check => check.kind === 'audience.recheck')
          ? { status: 'stale', candidate_count: null, excluded_count: null, eligible_count: null }
          : {
              status: preview.sourceStatus, candidate_count: preview.candidateCount, eligible_count: preview.eligibleCount,
              excluded_count: preview.candidateCount === null || preview.eligibleCount === null
                ? null : preview.candidateCount - preview.eligibleCount,
            }
      const findings = (kind: (check: { status: string; blocking: boolean }) => boolean) => preview.checks.filter(kind)
        .map(check => ({ check: check.kind, says: approvalFindingDescription(check), ...(check.blocking ? { next_step: findingNextStep(check.kind) } : {}) }))
      const blockers = findings(check => check.blocking)
      if (restriction) blockers.push({ ...restriction, next_step: 'Leave this issue on the Decision Desk for an operator.' })
      if (step && step.sendByAt.getTime() <= Date.now()) blockers.push({ check: 'send_by_expired',
        says: 'The send window has closed.', next_step: 'Propose a new send_at and review the draft again.' })
      const canSchedule = editable.campaign.state === 'draft' && !revision.subjectTest && !!revision.draftAudienceId
        && identity.id === revision.draftAudienceId && step?.channel === 'email' && step.scheduleMode === 'fixed'
      return { ...base, ...evidence, review_digest: preview.issueReviewDigest, open_tracking_enabled: preview.openTracking,
        scheduled_at: step?.scheduledAt.toISOString() ?? null, send_by: step?.sendByAt.toISOString() ?? null,
        revision_id: revision.id, saved_at: revision.updatedAt.getTime(), subject: revision.emailSubject, postal_address_present: Boolean(revision.physicalAddress.trim()),
        audience: { ...identity, selection_recorded: revision.draftAudienceId !== null, ...counts },
        ready_to_approve: blockers.length === 0, ready_to_schedule: canSchedule && blockers.length === 0,
        checks_passed: preview.checks.filter(check => check.status === 'passed' && !check.blocking).length,
        eligible_recipients: step?.channel === 'email' ? counts.eligible_count : preview.eligibleCount, blockers, advisories: findings(check => !check.blocking && check.status !== 'passed'),
        note: blockers.length ? 'Clear the blockers and review again before scheduling.'
          : canSchedule
            ? 'Use mango.issues.schedule with campaigns:send to request approval and scheduling under company policy. This review sent nothing.'
            : 'Agent scheduling needs an explicit audience and one fixed email step. The owner can review this issue on the Decision Desk.' }
    },
  }
}
export type NewsletterDesk = ReturnType<typeof newsletterDesk>
