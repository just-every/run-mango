import { productConfig } from '@/ext/config'
import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { draftCompositionSchema, type DraftComposition } from '@/core/features/campaigns/draft-composition'
import { CatalogUnavailable } from '@/core/features/campaigns/catalog-blocks'
import { ReusableBlockError } from '@/core/features/campaigns/reusable-block-model'
import { EmailTooLargeError } from '@/core/features/campaigns/email-size'
import { MobileEmailError } from '@/core/features/campaigns/email-mobile'
import { UnsettledEmailBodyError } from '@/core/features/campaigns/authoring-content'
import { recordActivity } from '@/core/features/auth/activity-record'
import type { NewsletterDesk } from './newsletter-desk.ts'
import { signupAudienceId, signupCohortInput, signupRules, signupSelection } from './signup-audience.ts'
import { draftAudience } from './issue-audiences.ts'

const refused = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })
const fields: Record<string, string> = { name: 'name', emailSubject: 'subject', emailBody: 'body_html', preheader: 'preheader', steps: 'send_at', inclusionRuleJson: 'audience_id', exclusionRulesJson: 'audience_id' }

function composition(args: Record<string, unknown>, agentName: string, audience: Pick<DraftComposition, 'inclusionRuleJson' | 'exclusionRulesJson' | 'messageCategory'>): DraftComposition {
  let content = {}
  if (audience.inclusionRuleJson && typeof args.campaign_id === 'string' && args.subject === undefined && args.body_html === undefined) {
    const extra = ['name', 'preheader', 'send_at', 'why_this_time', 'tracking_enabled'].find(field => Object.hasOwn(args, field))
    if (extra) throw refused(extra, 'Pass subject and body_html to edit the issue content or proposed time.')
  } else {
    if (typeof args.subject !== 'string') throw refused('subject', 'Pass a subject to create or edit issue content.')
    if (typeof args.body_html !== 'string') throw refused('body_html', 'Pass HTML to create or edit issue content.')
    content = {
      name: typeof args.name === 'string' && args.name.trim() ? args.name : args.subject,
      ...(typeof args.tracking_enabled === 'boolean' ? { trackingEnabled: args.tracking_enabled } : {}),
      emailSubject: args.subject, emailBody: args.body_html,
      ...(typeof args.preheader === 'string' ? { preheader: args.preheader } : {}),
      ...(typeof args.send_at === 'string' ? { steps: [{ channel: 'email', scheduleMode: 'fixed', timezone: productConfig.storeTimezone,
        localScheduledAt: args.send_at, whyThisTime: typeof args.why_this_time === 'string' ? args.why_this_time : `Proposed by ${agentName}.` }] } : {}),
    }
  }
  const parsed = draftCompositionSchema.safeParse({ ...content, ...audience })
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]!
  const field = String(issue.path[0])
  throw refused(Object.hasOwn(fields, field) ? fields[field]! : 'send_at', issue.message)
}

/** The body refusals the review page's save names (CAMP-022), named here as the body_html argument. */
async function bodySaved<T>(save: Promise<T>) {
  try { return await save } catch (error) {
    if (error instanceof CatalogUnavailable || error instanceof ReusableBlockError || error instanceof EmailTooLargeError
      || error instanceof MobileEmailError || error instanceof UnsettledEmailBodyError) throw refused('body_html', error.message)
    throw error
  }
}

/** Write this week's issue as a draft on the owner's desk; it never approves, schedules or sends. */
export function issueDraft(desk: () => NewsletterDesk) {
  return defineTool({
    name: 'mango.issues.draft',
    title: 'Draft a newsletter issue',
    description: 'Save a newsletter issue as a draft for the owner: subject, HTML body and, if you propose one, a send time in the newsletter\'s time zone. '
      + 'Use an audience_id from mango.audiences.list or mango.newsletter.report signup_cohorts.rows. A cohort sets the email consent category to its list and keeps its exact source, confirmation method and window. '
      + 'Use campaign_id and audience_id by themselves to change only the audience of an existing draft. To write content, pass subject and body_html. The draft waits on the owner\'s Decision Desk under "Waiting for approval"; '
      + 'the result gives its review address and the checks that still stop a send. Approving, scheduling and sending stay with the owner.',
    scope: 'campaigns:write',
    readOnly: false,
    classes: ['standard'],
    clauses: ['CAMP-002', 'AGENT-007', 'SURFACE-002'],
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string', minLength: 1, maxLength: 250, description: 'The email subject line, required along with body_html when writing content.' },
        tracking_enabled: { type: 'boolean', description: 'Propose tracking link clicks with the issue content. Off for new drafts unless requested. Omit on edits to preserve the saved choice.' },
        body_html: { type: 'string', minLength: 1, maxLength: 200000, description: 'The email body as HTML, required along with subject when writing content. Mango adds the postal address and unsubscribe footer and writes the plain-text part from it. {{displayName | fallback: there}} greets a subscriber by name.' },
        name: { type: 'string', maxLength: 160, description: 'The name on the owner\'s desk; the subject when left out.' },
        preheader: { type: 'string', maxLength: 250, description: 'The preview line inboxes show after the subject.' },
        send_at: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$', description: `A proposed send time, YYYY-MM-DDTHH:MM in the newsletter's time zone (${productConfig.storeTimezone}). Nothing sends until the owner approves.` },
        why_this_time: { type: 'string', minLength: 1, maxLength: 1000, description: 'Why this send time, shown to the owner beside it.' },
        campaign_id: { type: 'string', minLength: 1, maxLength: 200, description: 'A draft to replace the content of, from an earlier mango.issues.draft or mango.newsletter.report.' },
        signup_cohort: signupCohortInput,
        audience_id: { type: 'string', minLength: 1, maxLength: 256, description: 'An id from mango.audiences.list or a signup_cohorts row in mango.newsletter.report. An empty audience can be selected. Leave this out to keep the draft’s audience or start with newsletter subscribers.' },
      },
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    summary: args => ({ items: [typeof args.subject === 'string' ? `Draft newsletter issue: ${args.subject}` : 'Select a newsletter audience for an existing draft'] }),
    async run(args, ctx) {
      const work = desk()
      const cohort = await signupSelection(ctx.db, args)
      const audienceId = cohort ? signupAudienceId(cohort) : typeof args.audience_id === 'string' ? args.audience_id : undefined
      const audience = cohort ? signupRules(cohort) : audienceId === undefined ? undefined : await draftAudience(ctx.db, audienceId)
      if (audience === null) throw refused('audience_id', 'No audience has this id. Choose an id from mango.audiences.list.')
      const draft = composition(args, ctx.agent.name, audience ?? {})
      await work.loadSender()
      let campaignId: string
      let subject = draft.emailSubject
      if (typeof args.campaign_id === 'string') {
        const editable = await work.services.campaignService.campaignDetail(args.campaign_id, true)
        if (!editable?.revision || editable.revision.state !== 'draft') throw refused('campaign_id', 'No draft has this campaign_id. Leave it out to start a new draft.')
        if (audience && !cohort && editable.revision.draftAudienceId?.startsWith('signup:')) draft.messageCategory = 'newsletter'
        subject ??= editable.revision.emailSubject
        // As on the review page: a draft written before the postal address was saved takes it from Settings.
        const address = work.authoring.defaults().sender.physicalAddress
        const saved = await bodySaved(work.services.campaignService.updateDraft(editable.revision.id,
          { ...draft, ...(draft.emailBody !== undefined && address && !editable.revision.physicalAddress.trim() ? { physicalAddress: address } : {}) }, true, ctx.person.id, audienceId))
        if (saved.kind !== 'written') throw refused('campaign_id', saved.kind === 'stale_revision' ? 'The draft changed while saving; call again.' : 'This draft can no longer be changed here; the owner can open it.')
        campaignId = args.campaign_id
      } else campaignId = (await bodySaved(work.authoring.create(draft, ctx.person.id, audienceId))).campaignId
      // The owner's desk, review page and Activity say which agent drafted it and for whom (truthful attribution).
      await recordActivity(ctx.db, { key: `agent-draft:${ctx.operationId}`, action: 'agent.draft-prepared', entityType: 'campaign', entityId: campaignId,
        actorType: 'agent', actorId: ctx.agent.id, detail: { agent: ctx.agent.name, for: ctx.person.id, subject } })
      return { result: { saved: true, waiting_for: 'the owner, on the Decision Desk under "Waiting for approval"', ...await work.review(campaignId) } }
    },
  })
}
