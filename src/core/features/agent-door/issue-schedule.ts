import { nativeBatch } from './native-batch'
import { defineTool, ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { agentDelegation } from '../auth/agent-delegation'
import { schedulableAudience, scheduleClasses, testPreview } from './schedule-preview'
import { evaluateAudience } from '../lifecycle/evaluate-audience'
import { openTrackingSettings } from '../insights/open-tracking'
import { issueReviewDigest } from '../lifecycle/issue-commitment'
import type { NewsletterDesk } from './newsletter-desk.ts'

const changed = () => new ToolRefusal('approval_evidence_changed',
  'This request failed its revision, audience or authority check. Check any earlier schedule separately.')
const unsupported = () => new ToolRefusal('invalid_arguments',
  'Choose an unscheduled draft with an explicit audience and one fixed email time. Subject tests need mango.issues.delegate. Leave sponsored issues with the owner.')

// Classification must be read-only even for a blocked call. Use the same
// eligibility calculation as approval, without saving findings or contacting mail.
async function selection(work: NewsletterDesk, delegated: boolean, args: Record<string, unknown>) {
  const campaignId = args.campaign_id as string, revisionId = args.revision_id as string
  const snapshot = await work.repository.readRevisionSnapshot(campaignId, revisionId)
  if (!snapshot || snapshot.campaign.state !== 'draft' || snapshot.campaign.activeRevisionId !== revisionId
    || snapshot.revision.state !== 'draft' || snapshot.revision.updatedAt.getTime() !== args.saved_at
    || snapshot.draftAudienceId !== args.audience_id) throw changed()
  const { revision, steps, draftAudienceId } = snapshot
  const step = steps[0]
  if (!schedulableAudience(draftAudienceId, revision) || steps.length !== 1 || step.channel !== 'email' || step.scheduleMode !== 'fixed'
    || (!delegated && revision.subjectTest)) throw unsupported()
  const { audience, candidates } = await evaluateAudience(work.services.lifecycleRuntime, work.repository,
    { ...revision, channels: ['email'] }, new Date())
  const tracking = await openTrackingSettings(work.services.database.$client)
  if (audience.status !== 'ok' || await issueReviewDigest(snapshot, candidates, tracking) !== args.review_digest) throw changed()
  const choice = delegated ? await agentDelegation(work.services.database.$client) : null
  if (choice && choice.id !== args.delegation_id) throw changed()
  return { ...(choice ? { delegation_id: choice.id } : {}), delegation_enabled: !choice || (revision.subjectTest ? choice.subjectTests : choice.retrospective),
    retrospective: !!choice?.retrospective,
    sender_name: revision.senderName,
    subject_test: revision.subjectTest ? testPreview(revision.subjectTest, candidates.length) : null,
    campaign_id: campaignId, revision_id: revisionId, saved_at: revision.updatedAt.getTime(),
    audience_id: draftAudienceId, scheduled_at: step.scheduledAt.toISOString(), send_by: step.sendByAt.toISOString(),
    tracking_enabled: revision.trackingEnabled, open_tracking_enabled: tracking.enabled, recipients: candidates.length }
}

// An approved call retains its original operation ID but executes under a
// separate audit row. Bind the native approval to that exact execution.
export async function execution(ctx: ToolContext, tool: string) {
  const row = await ctx.db.prepare(`SELECT id, json_extract(row,'$.decision') decision,
    json_extract(evidence,'$.document.reviewers') reviewers,
    json_type(evidence,'$.document.spend.caps') caps FROM agent_door_audit WHERE agent=?
    AND ${ctx.approvers.length ? "json_extract(row,'$.operation_id')" : 'id'}=? AND json_extract(row,'$.outcome')='running'
    AND json_extract(row,'$.tool')=?`).bind(ctx.agent.id, ctx.operationId, tool)
    .first<{id:string; decision:string; reviewers:string|null; caps:string|null}>()
  if (!row) throw changed()
  if (row.caps) throw new ToolRefusal('spend_caps_not_enforced',
    'This version of the agent door cannot enforce provider spend caps. This attempt was refused.',
    { next: 'Keep the original key and arguments. Check any earlier schedule with the owner. Do not repeat it or change policy to collect a result.' })
  return row
}

export function issueSchedule(desk: () => NewsletterDesk, delegated = false) {
  const name = delegated ? 'mango.issues.delegate' : 'mango.issues.schedule'
  // The registry is per request. Delayed approval reclassifies from storage.
  let selected: Awaited<ReturnType<typeof selection>>
  return defineTool({
    name,
    title: delegated ? 'Schedule a delegated email or subject test' : 'Approve and schedule a reviewed newsletter issue',
    description: delegated ? 'With campaigns:delegate and explicit owner settings, schedule a saved fixed-time subject test or email with retrospective review enabled. Copy delegation_id and all five schedule fields from mango.issues.review. Policy covers the full audience. Wait for approval at /agents. Do not repeat a request to check its outcome. Follow review and delivery in mango.newsletter.report.'
      : 'Commit one saved, fixed-time email to its explicitly selected audience. Copy campaign_id, revision_id, saved_at, audience.id as audience_id and review_digest from mango.issues.review. '
      + 'Requires campaigns:send and the company policy decision. Wait for approval at /agents. Do not repeat a request to check its outcome. Check scheduled and blockers, then follow queued, held, accepted, failed and delivered counts with mango.newsletter.report using campaign_id.',
    scope: delegated ? 'campaigns:delegate' : 'campaigns:send',
    readOnly: false,
    classes: ['commitment', 'external', 'live'],
    clauses: ['CAMP-004', 'SEND-001', 'SURFACE-002', 'SURFACE-005', 'SURFACE-006'],
    inputSchema: {
      type: 'object',
      properties: {
        ...(delegated ? { delegation_id: { type: 'string' as const, minLength: 1, maxLength: 64 } } : {}),
        campaign_id: { type: 'string', minLength: 1, maxLength: 200 },
        revision_id: { type: 'string', minLength: 1, maxLength: 200 },
        saved_at: { type: 'integer', minimum: 0 },
        audience_id: { type: 'string', minLength: 1, maxLength: 256 },
        review_digest: { type: 'string', pattern: '^[0-9a-f]{64}$', description: 'Binds the saved issue, timing, rules and eligible readers returned by review.' },
      },
      required: ['campaign_id', 'revision_id', 'saved_at', 'audience_id', 'review_digest', ...(delegated ? ['delegation_id'] : [])],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    async target(args, ctx) {
      const revision = await ctx.db.prepare('SELECT id FROM campaign_revisions WHERE campaign_id=? AND id=?')
        .bind(args.campaign_id, args.revision_id).first<{id:string}>()
      return revision && {kind: 'campaign-revision', id: revision.id}
    },
    async classify(args, _ctx, completed) {
      if (completed) return [...completed]
      selected = await selection(desk(), delegated, args)
      return scheduleClasses(selected.campaign_id, selected.recipients)
    },
    summary: args => ({
      target: { id: selected.revision_id, name: 'Newsletter email' },
      items: [desk().reviewUrl(selected.campaign_id), `Saved at ${new Date(selected.saved_at).toISOString()}`,
        `${selected.recipients} eligible readers in ${selected.audience_id}`,
        ...(delegated ? [`Delegation ${selected.delegation_id}. Review ${selected.retrospective ? 'does not delay delivery' : 'holds delivery until marked'}.`] : []),
        ...(selected.subject_test ? [
          `From ${selected.sender_name}. Test ${selected.subject_test.sample} readers (${selected.subject_test.audiencePercent}%). Hold ${selected.subject_test.remainder} for the result.`,
          `Highest unique click rate after ${selected.subject_test.durationMinutes} minutes, minimum ${selected.subject_test.minimumClickPercent}%. Use the default for ties, missing handoffs or a missed threshold.`,
          ...selected.subject_test.subjects.map((subject, index) =>
            `Variant ${index}${index === selected.subject_test!.defaultVariant ? ' (default)' : ''} — ${subject}`),
        ] : []),
        `Click tracking ${selected.tracking_enabled ? 'on' : 'off'}, open estimates ${selected.open_tracking_enabled ? 'on' : 'off'}`,
        `Send at ${selected.scheduled_at} by ${selected.send_by}`, `Review ${args.review_digest}`],
    }),
    async run(args, ctx) {
      const { id, decision, reviewers } = await execution(ctx, name)
      if (!selected.delegation_enabled) return { result: { ...selected, scheduled: false, state: 'held',
        blockers: ['delegation_disabled'], next: 'Ask the owner to review delegated email scheduling in Settings.' } }
      const review = decision === 'review'
      if (delegated && review && !await desk().canReview(ctx, JSON.parse(reviewers ?? '[]'))) {
        throw new ToolRefusal('invalid_arguments', 'Ask the Business to designate a reviewer who can act at /agents.')
      }
      const reviewMode = review ? selected.retrospective ? 'retrospective' : 'pre_send' : null
      const restriction = await desk().scheduleRestriction(selected.campaign_id)
      if (restriction) return { result: { ...selected, scheduled: false, state: 'held', blockers: [restriction.check], next: restriction.says } }
      if (Date.parse(selected.send_by) <= ctx.now()) return { result: { ...selected, scheduled: false,
        state: 'held', blockers: ['send_by_expired'], next: 'Save a new send_at and review the issue again.' } }
      const result = await desk().approval.approve({
        campaignId: selected.campaign_id, revisionId: selected.revision_id, savedAt: selected.saved_at,
        operatorId: ctx.person.id, idempotencyKey: `agent-schedule:${id}`,
        agent: { batch: nativeBatch(ctx), id: ctx.agent.id, name: ctx.agent.name, operationId: ctx.operationId, executionId: id,
          delegationId: selected.delegation_id, reviewMode: reviewMode ?? undefined,
          approvedBy: ctx.approvers.map(person => person.id), audienceId: selected.audience_id, reviewDigest: args.review_digest as string },
      })
      if (result.kind === 'blocked') return { result: { ...selected, scheduled: false, state: 'held',
        blockers: result.blockers.map(check => check.kind), next: 'Read mango.issues.review for the current checks. Clear blockers before a new request.' } }
      if (result.kind !== 'approved') throw changed()
      const wait = reviewMode === 'pre_send'
      return { result: { ...selected, scheduled: true, state: 'scheduled', operation_id: ctx.operationId,
        decision, review_mode: reviewMode, delivery: wait ? 'awaiting_review' : 'queued',
        next: wait ? 'Handoff waits for a reviewer at /agents. Follow mango.newsletter.report with campaign_id.'
          : review ? 'Review at /agents. Dispatch does not wait for a mark. Follow mango.newsletter.report.'
          : 'Check mango.newsletter.report with campaign_id for the current delivery counts.' },
        undo: { campaignId: selected.campaign_id, revisionId: selected.revision_id } }
    },
    async undo(saved, ctx) {
      const record = saved as {campaignId?: string; revisionId?: string}
      if (!record?.campaignId || !record.revisionId || !await desk().repository.cancelCampaign(
        record.campaignId, ctx.person.id, new Date(ctx.now()), record.revisionId,
      )) throw new ToolRefusal('undo_unavailable', 'This revision changed or handoff has started. Check the campaign and cancel any remaining work there.')
    },
  })
}
