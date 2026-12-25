import { nativeBatch } from './native-batch'
import { z } from 'zod'
import { subjectTestSchema } from '../campaigns/subject-test'
import { defineTool, ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { draftCompositionSchema, type DraftComposition } from '@/core/features/campaigns/draft-composition'
import { CatalogUnavailable } from '@/core/features/campaigns/catalog-blocks'
import { ReusableBlockError } from '@/core/features/campaigns/reusable-block-model'
import { EmailTooLargeError } from '@/core/features/campaigns/email-size'
import { MobileEmailError } from '@/core/features/campaigns/email-mobile'
import { UnsettledEmailBodyError } from '@/core/features/campaigns/authoring-content'
import { defaultSendByLocalTime, localDateAtTime, localScheduleTime } from '@/core/features/lifecycle/schedule'
import { productConfig } from '@/ext/config'
import type { NewsletterDesk } from './newsletter-desk.ts'
import { signupAudienceId, signupCohortInput, signupRules, signupSelection } from './signup-audience.ts'
import { handoverInput } from './segment-handover'
import { draftSegment, segmentDraftBatch } from './draft-segment'
import { draftAudience } from './issue-audiences.ts'
import { cardLines } from './sender-check'

const subjectTestInput = {
  ...z.toJSONSchema(subjectTestSchema.nullable(), { io: 'input' }),
  description: 'Propose or replace the whole test. Give distinct plain subjects without tags, a sample percentage, duration, minimum tracked click rate (%) and zero-based defaultVariant. One fixed-time email with click tracking and a trackable link is required for approval. Omit to keep the saved test or pass null to remove it. Tracking is a separate choice.',
}

const refused = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })
const fields: Record<string, string> = { name: 'name', emailSubject: 'subject', subjectTest: 'subject_test', emailBody: 'body_html', preheader: 'preheader', steps: 'send_at', inclusionRuleJson: 'audience_id', exclusionRulesJson: 'audience_id' }

function composition(args: Record<string, unknown>, agentName: string, timeZone: string, audience: Pick<DraftComposition, 'inclusionRuleJson' | 'exclusionRulesJson' | 'messageCategory'>): DraftComposition {
  let content = {}
  if (args.send_by !== undefined && args.send_at === undefined) throw refused('send_by', 'Pass send_at along with send_by.')
  const partialEdit = typeof args.campaign_id === 'string' && args.subject === undefined && args.body_html === undefined
  if (partialEdit && (audience.inclusionRuleJson || args.subject_test !== undefined)) {
    if (audience.inclusionRuleJson && args.subject_test !== undefined) throw refused('subject_test', 'Change the test separately from an audience-only edit or pass subject and body_html.')
    const extra = ['name', 'preheader', 'send_at', 'send_by', 'why_this_time', 'tracking_enabled'].find(field => Object.hasOwn(args, field))
    if (extra) throw refused(extra, 'Pass subject and body_html to edit the issue content or proposed time.')
  } else {
    if (typeof args.subject !== 'string') throw refused('subject', 'Pass a subject to create or edit issue content.')
    if (typeof args.body_html !== 'string') throw refused('body_html', 'Pass HTML to create or edit issue content.')
    content = {
      name: typeof args.name === 'string' && args.name.trim() ? args.name : args.subject,
      ...(typeof args.tracking_enabled === 'boolean' ? { trackingEnabled: args.tracking_enabled } : {}),
      emailSubject: args.subject, emailBody: args.body_html,
      ...(typeof args.preheader === 'string' ? { preheader: args.preheader } : {}),
      ...(typeof args.send_at === 'string' ? { steps: [{ channel: 'email', scheduleMode: 'fixed', timezone: timeZone,
        localScheduledAt: args.send_at, ...(typeof args.send_by === 'string' ? { localSendByAt: args.send_by } : {}), whyThisTime: typeof args.why_this_time === 'string' ? args.why_this_time : `Proposed by ${agentName}.` }] } : {}),
    }
  }
  const test = args.subject_test === undefined ? {} : { subjectTest: args.subject_test }
  const parsed = draftCompositionSchema.safeParse({ ...content, ...audience, ...test })
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]!
  const field = String(issue.path[0])
  // The time itself is checked first, so a step refused as a whole is a deadline that comes too early.
  if (field === 'steps' && args.send_by !== undefined && (issue.path.length === 2 || issue.path.at(-1) === 'localSendByAt')) throw refused('send_by', issue.message)
  throw refused(Object.hasOwn(fields, field) ? fields[field]! : 'send_at', issue.message)
}

type SavedStep = { channel: string; scheduledAt: Date; sendByAt: Date; timezone: string }
/** A new send time without a send_by keeps the deadline that somebody chose for this draft. The usual one moves with the day. */
function keepDeadline(draft: DraftComposition, saved: SavedStep[]) {
  const [step] = draft.steps ?? [], [before] = saved
  if (!step || saved.length !== 1 || before!.channel !== 'email') return
  const usual = localDateAtTime(before!.scheduledAt, before!.timezone, productConfig.defaultSendByLocalTime ?? defaultSendByLocalTime)
  if (localScheduleTime(before!.sendByAt, before!.timezone) === usual) return
  if (before!.sendByAt.getTime() <= Date.parse(step.scheduledAt)) throw refused('send_by',
    `This draft has a send-by time of its own, ${localScheduleTime(before!.sendByAt, before!.timezone)} (${before!.timezone}), which is not after the new send_at. Ask the owner how long the issue may go out and pass send_by.`)
  step.sendByAt = before!.sendByAt.toISOString()
}

/** The body refusals the review page's save names (CAMP-022), named here as the body_html argument. */
async function bodySaved<T>(save: Promise<T>) {
  try { return await save } catch (error) {
    if (error instanceof CatalogUnavailable || error instanceof ReusableBlockError || error instanceof EmailTooLargeError
      || error instanceof MobileEmailError || error instanceof UnsettledEmailBodyError) throw refused('body_html', error.message)
    throw error
  }
}

/** When a person last saved the draft. An agent's save leaves a receipt at its time, which carries the person's save before it. */
async function lastPersonSave(ctx: ToolContext, campaignId: string, savedAt: number) {
  const receipt = await ctx.db.prepare(`SELECT json_extract(detail_json,'$.person_saved_at') person FROM lifecycle_audit_entries
    WHERE entity_type='campaign' AND entity_id=? AND action='agent.draft-prepared' AND occurred_at=? ORDER BY person DESC LIMIT 1`)
    .bind(campaignId, savedAt).first<{ person: number | null }>()
  return receipt ? receipt.person : savedAt
}
/** A yes to a waiting change must not overwrite what a person wrote into the draft meanwhile. */
async function askedBefore(ctx: ToolContext, personSavedAt: number | null) {
  if (!ctx.approvers.length || personSavedAt === null) return false
  const row = await ctx.db.prepare('SELECT at FROM agent_door_audit WHERE id=?').bind(ctx.operationId).first<{ at: string }>()
  return personSavedAt > Date.parse(row?.at ?? '')
}

/** Write this week's issue as a draft on the owner's desk; it never approves, schedules or sends. */
export function issueDraft(desk: () => NewsletterDesk, timeZone: string) {
  return defineTool({
    name: 'mango.issues.draft',
    title: 'Draft a newsletter issue',
    description: 'Save an unsent newsletter draft: subject, HTML body and, if you propose one, a send time in the newsletter\'s time zone. '
      + 'Use an audience_id from mango.audiences.list or mango.newsletter.report signup_cohorts.rows. A cohort sets the email consent category to its list and keeps its exact source, confirmation method and window. '
      + 'Use campaign_id and audience_id by themselves to change only the audience of an existing draft. To write content, pass subject and body_html. Keep receipt_id to compare this save in draft_receipts. '
      + 'Pass campaign_id and subject_test alone to edit just the test. '
      + 'Review with mango.issues.review. Only separate scheduling or native approval can schedule delivery.',
    scope: 'campaigns:write',
    readOnly: false,
    // The answer repeats the review, whose names and checks others can have written.
    untrusted: true,
    classes: ['standard'],
    clauses: ['CAMP-002', 'AGENT-007', 'SURFACE-002'],
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string', minLength: 1, maxLength: 250, description: 'The email subject line, required along with body_html when writing content.' },
        subject_test: subjectTestInput,
        tracking_enabled: { type: 'boolean', description: 'Propose tracking link clicks with the issue content. Off for new drafts, and then nobody can say later how many readers clicked. Ask the owner once whether to count. The letter looks the same to readers, but its links lead through this Mango’s web address before the page opens. Omit on edits to preserve the saved choice.' },
        body_html: { type: 'string', minLength: 1, maxLength: 200000, description: 'The email body as HTML, required along with subject when writing content. Mango adds the postal address and unsubscribe footer and writes the plain-text part from it. {{displayName | fallback: there}} greets a subscriber by name.' },
        name: { type: 'string', maxLength: 160, description: 'The name on the owner\'s desk; the subject when left out.' },
        preheader: { type: 'string', maxLength: 250, description: 'The preview line inboxes show after the subject.' },
        send_at: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$', description: `A proposed send time, YYYY-MM-DDTHH:MM in the newsletter's time zone (${timeZone}). The answer repeats it with its zone and UTC instant. Saving the time does not schedule a send. To change only the time of a draft, pass its subject and body_html again.` },
        send_by: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$', description: 'The proposed latest time for the last copy, in the same form and zone as send_at, and only along with it. Whoever still waits then gets no letter. '
          + 'Left out, a new draft stops at the end of the send day, and an existing draft keeps a send-by time chosen for it. sending_time in the answer names one that is long enough. Agree a later time with the owner.' },
        why_this_time: { type: 'string', minLength: 1, maxLength: 1000, description: 'Why this send time, shown to the owner beside it.' },
        campaign_id: { type: 'string', minLength: 1, maxLength: 200, description: 'A draft to replace the content of, from an earlier mango.issues.draft or mango.newsletter.report.' },
        signup_cohort: signupCohortInput,
        handover_id: handoverInput,
        segment_revision: { type: 'string', format: 'uuid', description: 'For a managed segment, include handover_id if delegated and copy revision from mango.segments.preview with segment_id as audience_id. Refuses a changed or retired selection.' },
        audience_id: { type: 'string', minLength: 1, maxLength: 256, description: 'An id from mango.audiences.list or a signup_cohorts row in mango.newsletter.report. An empty audience can be selected. Leave this out to keep the draft’s audience or start with newsletter subscribers.' },
      },
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    async target(args, ctx) {
      if (!args.segment_revision && !args.handover_id) return null
      const segment = await draftSegment(desk().services.lifecycleRuntime.platform, ctx, args)
      return segment && { kind: 'audience-segment', id: segment.id }
    },
    async classify(args, ctx, completed) {
      if (completed && args.handover_id) await draftSegment(desk().services.lifecycleRuntime.platform, ctx, args, true)
      return [{ class: 'standard', facts: { measure: 1 } }]
    },
    async summary(args, ctx) {
      const items = typeof args.subject === 'string' ? [`Draft newsletter issue: ${args.subject}`] : []
      // An approval binds this summary, so a pending proposal cannot be read in a zone chosen later.
      if (typeof args.send_at === 'string') items.push(`Proposed for ${args.send_at} ${timeZone}`)
      if (typeof args.send_by === 'string') items.push(`Nothing more leaves after ${args.send_by} ${timeZone}`)
      if (args.subject_test !== undefined) items.push(args.subject_test === null ? 'Remove the subject-line test' : 'Save a proposed subject-line test')
      if (!items.length) items.push('Select a newsletter audience for an existing draft')
      if (typeof args.campaign_id === 'string') {
        const saved = await ctx.db.prepare('SELECT name FROM campaign_revisions WHERE campaign_id=? ORDER BY version DESC LIMIT 1').bind(args.campaign_id).first<{ name: string }>()
        items.push(...await cardLines(ctx, 'Changes the saved draft ', saved && `“${saved.name}” (${args.campaign_id})`))
      }
      if (typeof args.audience_id === 'string' && !args.segment_revision) items.push(...await cardLines(ctx, 'Audience: ', args.audience_id))
      if (args.segment_revision) items.push(`Segment ${args.audience_id} at revision ${args.segment_revision}`)
      if (args.handover_id) items.push(`Newsletter handover ${args.handover_id}`)
      return { items }
    },
    async run(args, ctx) {
      const work = desk()
      const cohort = await signupSelection(ctx.db, args)
      const audienceId = cohort ? signupAudienceId(cohort) : typeof args.audience_id === 'string' ? args.audience_id : undefined
      const platform = work.services.lifecycleRuntime.platform
      const segment = await draftSegment(platform, ctx, args)
      const audience = segment?.current ? { inclusionRuleJson: segment.current.inclusionRuleJson,
        exclusionRulesJson: segment.current.exclusionRulesJson, messageCategory: 'newsletter' }
        : cohort ? signupRules(cohort) : audienceId === undefined ? undefined : await draftAudience(ctx.db, audienceId)
      if (audience === null) throw refused('audience_id', 'Choose a staff selection or pass the exact segment_revision for a managed segment.')
      const draft = composition(args, ctx.agent.name, timeZone, audience ?? {})
      await work.loadSender()
      let campaignId: string
      const batch = segment ? segmentDraftBatch(platform, ctx, segment, args.handover_id) : nativeBatch(ctx)
      const save = { batch, id: crypto.randomUUID(), agent: ctx.agent.name, agentId: ctx.agent.id, operationId: ctx.operationId, audienceId,
        segment: segment && args.handover_id ? { id: segment.id, revision: segment.revision, handoverId: String(args.handover_id) } : undefined }
      if (typeof args.campaign_id === 'string') {
        const editable = await work.services.campaignService.campaignDetail(args.campaign_id, true)
        if (!editable?.revision || editable.revision.state !== 'draft') throw refused('campaign_id', 'No editable draft matches this campaign_id. Check its history with the owner.')
        if (args.send_by === undefined) keepDeadline(draft, editable.steps)
        const personSavedAt = await lastPersonSave(ctx, args.campaign_id, editable.revision.updatedAt.getTime())
        if (await askedBefore(ctx, personSavedAt))
          throw refused('campaign_id', 'Somebody edited this draft after you asked, so nothing was replaced. Read it with mango.issues.review and ask again.')
        if (args.handover_id && editable.revision.messageCategory !== 'newsletter') throw refused('campaign_id', 'Choose a private newsletter draft.')
        if (audience && !cohort && editable.revision.draftAudienceId?.startsWith('signup:')) draft.messageCategory = 'newsletter'
        // Delivery refuses a sender other than the one in Settings, so a draft written before it was saved takes it here.
        const { physicalAddress, ...sender } = work.authoring.sender()
        const saved = await bodySaved(work.services.campaignService.updateDraft(editable.revision.id,
          { ...draft, ...(draft.emailBody !== undefined && physicalAddress ? { ...sender, physicalAddress } : {}) }, true, ctx.person.id, { ...save, personSavedAt, expectedAt: editable.revision.updatedAt.getTime() }))
        if (saved.kind !== 'written') throw refused('campaign_id', saved.kind === 'stale_revision' ? 'The draft changed while saving. Check the current draft and its receipts with mango.issues.review.' : 'This draft can no longer be changed here; the owner can open it.')
        campaignId = args.campaign_id
      } else campaignId = (await bodySaved(work.authoring.create(draft, ctx.person.id, save))).campaignId
      const review = await work.review(campaignId, ctx, save.id)
      return { result: { saved: true, campaign_id: campaignId, receipt_id: save.id,
        waiting_for: 'separate scheduling or native approval on the Decision Desk', ...review } }
    },
  })
}
