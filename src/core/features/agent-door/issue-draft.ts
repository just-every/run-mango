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

const refused = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })
const fields: Record<string, string> = { name: 'name', emailSubject: 'subject', emailBody: 'body_html', preheader: 'preheader', steps: 'send_at' }

function composition(args: Record<string, unknown>, agentName: string): DraftComposition {
  const subject = String(args.subject)
  const parsed = draftCompositionSchema.safeParse({
    name: typeof args.name === 'string' && args.name.trim() ? args.name : subject,
    emailSubject: subject, emailBody: String(args.body_html),
    ...(typeof args.preheader === 'string' ? { preheader: args.preheader } : {}),
    ...(typeof args.send_at === 'string' ? { steps: [{ channel: 'email', scheduleMode: 'fixed', timezone: productConfig.storeTimezone,
      localScheduledAt: args.send_at, whyThisTime: typeof args.why_this_time === 'string' ? args.why_this_time : `Proposed by ${agentName}.` }] } : {}),
  })
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]!
  throw refused(fields[String(issue.path[0])] ?? 'send_at', issue.message)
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
      + 'Pass campaign_id to replace the content of a draft that is still a draft. The draft waits on the owner\'s Decision Desk under "Waiting for approval"; '
      + 'the result gives its review address and the checks that still stop a send. Approving, scheduling and sending stay with the owner.',
    scope: 'campaigns:write',
    readOnly: false,
    classes: ['standard'],
    clauses: ['CAMP-002', 'AGENT-007', 'SURFACE-002'],
    inputSchema: {
      type: 'object',
      properties: {
        subject: { type: 'string', minLength: 1, maxLength: 250, description: 'The email subject line.' },
        body_html: { type: 'string', minLength: 1, maxLength: 200000, description: 'The email body as HTML: headings, paragraphs, lists and links. Mango adds the postal address and unsubscribe footer and writes the plain-text part from it. {{displayName | fallback: there}} greets a subscriber by name.' },
        name: { type: 'string', maxLength: 160, description: 'The name on the owner\'s desk; the subject when left out.' },
        preheader: { type: 'string', maxLength: 250, description: 'The preview line inboxes show after the subject.' },
        send_at: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$', description: `A proposed send time, YYYY-MM-DDTHH:MM in the newsletter's time zone (${productConfig.storeTimezone}). Nothing sends until the owner approves.` },
        why_this_time: { type: 'string', minLength: 1, maxLength: 1000, description: 'Why this send time, shown to the owner beside it.' },
        campaign_id: { type: 'string', minLength: 1, maxLength: 200, description: 'A draft to replace the content of, from an earlier mango.issues.draft or mango.newsletter.report.' },
      },
      required: ['subject', 'body_html'],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    summary: args => ({ items: [`Draft newsletter issue: ${String(args.subject)}`] }),
    async run(args, ctx) {
      const work = desk(), draft = composition(args, ctx.agent.name)
      let campaignId: string
      if (typeof args.campaign_id === 'string') {
        const editable = await work.services.campaignService.campaignDetail(args.campaign_id, true)
        if (!editable?.revision || editable.revision.state !== 'draft') throw refused('campaign_id', 'No draft has this campaign_id. Leave it out to start a new draft.')
        // As on the review page: a draft written before the postal address was saved takes it from Settings.
        const address = work.authoring.defaults().sender.physicalAddress
        const saved = await bodySaved(work.services.campaignService.updateDraft(editable.revision.id,
          { ...draft, ...(address && !editable.revision.physicalAddress.trim() ? { physicalAddress: address } : {}) }, true, ctx.person.id))
        if (saved.kind !== 'written') throw refused('campaign_id', saved.kind === 'stale_revision' ? 'The draft changed while saving; call again.' : 'This draft can no longer be changed here; the owner can open it.')
        campaignId = args.campaign_id
      } else campaignId = (await bodySaved(work.authoring.create(draft, ctx.person.id))).campaignId
      // The owner's desk, review page and Activity say which agent drafted it and for whom (truthful attribution).
      await recordActivity(ctx.db, { key: `agent-draft:${ctx.operationId}`, action: 'agent.draft-prepared', entityType: 'campaign', entityId: campaignId,
        actorType: 'agent', actorId: ctx.agent.id, detail: { agent: ctx.agent.name, for: ctx.person.id, subject: draft.emailSubject } })
      return { result: { saved: true, waiting_for: 'the owner, on the Decision Desk under "Waiting for approval"', ...await work.review(campaignId) } }
    },
  })
}
