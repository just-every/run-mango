import { createAppServices } from '@/core/app/app'
import type { Platform } from '@/core/shared/platform'
import { createAuthoringService } from '@/core/features/campaigns/authoring-service'
import { approvalFindingDescription, findingNextStep } from '@/core/features/campaigns/approval-finding-words'
import { createLifecycleServices } from '@/core/features/lifecycle'
import { loadSenderSettings } from '../settings/sender-persistence'
import { audienceIdentity } from './issue-audiences.ts'

/** The desk actions the agent door's newsletter tools share: the same services the owner's pages call. */
export function newsletterDesk(platform: Platform) {
  const services = createAppServices(platform)
  const approval = createLifecycleServices(services.lifecycleRuntime).approval
  const authoring = createAuthoringService(platform, services.lifecycleRuntime, services.storeService)
  const origin = platform.config.publicBaseUrl.origin
  async function emailAudience(rules: Omit<Parameters<typeof authoring.audience>[0], 'channels' | 'stepCounts'>) {
    const counts = await authoring.audience({ ...rules, channels: ['email'] })
    return { status: counts.status, candidate_count: counts.candidateCount, excluded_count: counts.excludedCount, eligible_count: counts.eligibleCount }
  }
  return {
    services,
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
      const base = { campaign_id: campaignId, tracking_enabled: revision.trackingEnabled, name: revision.name, state: editable.campaign.state, review_url: `${origin}/app/campaigns/${campaignId}/review` }
      if (revision.state !== 'draft') return { ...base, ...(receiptId ? {} : { draft_receipts: receipts }), ready_to_approve: false, checks_passed: 0, blockers: [], advisories: [], note: 'Only a draft is reviewed; this campaign is no longer a draft.' }
      const [identity, counts] = await Promise.all([
        audienceIdentity(platform.database.$client, revision.draftAudienceId, revision),
        emailAudience({ ...revision, campaignId }),
      ])
      const preview = await approval.preview({ campaignId, revisionId: revision.id, savedAt: revision.updatedAt.getTime() })
      if (preview.kind !== 'preview') return { ...base, ready_to_approve: false, checks_passed: 0, blockers: [], advisories: [], note: 'The draft changed while it was checked; review it again.' }
      const findings = (kind: (check: { status: string; blocking: boolean }) => boolean) => preview.checks.filter(kind)
        .map(check => ({ check: check.kind, says: approvalFindingDescription(check), ...(check.blocking ? { next_step: findingNextStep(check.kind) } : {}) }))
      const blockers = findings(check => check.blocking)
      return { ...base, ...(receiptId ? {} : { draft_receipts: receipts }), revision_id: revision.id, saved_at: revision.updatedAt.getTime(), subject: revision.emailSubject, postal_address_present: Boolean(revision.physicalAddress.trim()),
        audience: { ...identity, selection_recorded: revision.draftAudienceId !== null, ...counts },
        ready_to_approve: blockers.length === 0,
        checks_passed: preview.checks.filter(check => check.status === 'passed' && !check.blocking).length,
        eligible_recipients: preview.eligibleCount, blockers, advisories: findings(check => !check.blocking && check.status !== 'passed'),
        note: blockers.length ? 'Each blocker is cleared by the owner or in Settings; approving and sending are the owner’s.' : 'Nothing blocks approval. Approving it, and so scheduling the send, is the owner’s.' }
    },
  }
}
export type NewsletterDesk = ReturnType<typeof newsletterDesk>
