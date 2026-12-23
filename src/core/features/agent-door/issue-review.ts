import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import type { NewsletterDesk } from './newsletter-desk.ts'

/** What still stops a draft from being approved and sent: the review page's own approval checks. */
export function issueReview(desk: () => NewsletterDesk) {
  return defineTool({
    name: 'mango.issues.review',
    title: 'Review what stops a send',
    description: 'Read a draft’s saved issue and audience, even without a send time. audience.selection_recorded tells you whether an audience ID was saved on this revision. For a signup cohort, audience.signup_cohort records the exact list, source, confirmation method and UTC window. For a saved segment, audience.rules_changed means the draft still uses an earlier copy. Audience counts show the candidates, exclusions and eligible email contacts; counts are null if the audience cannot be evaluated. '
      + 'For subject_test, sample rounds down from eligible email readers. audience_sufficient requires at least one per subject. Check the remainder, tracking, cutoff_if_approved_now and default_subject. A null count is unknown. '
      + 'draft_receipts compares recent agent saves with the current proposal (unchanged, superseded or unknown). '
      + 'Run the owner’s approval checks and read each blocker with its next step, advisories and how many checks passed. '
      + 'For an issue that is no longer a draft, message returns its saved subject, preheader and body_html. '
      + 'sender_check gives the exact end of the owner’s sender check, and its warning says when this issue goes out after that. '
      + 'The owner controls the mail provider, postal address and sender verification. When ready_to_schedule is true, check scheduled_at and send_by in UTC (local_schedule gives the same times in the step’s own time zone) and pass review_digest and the exact saved identifiers to authority.tool with authority.required_scope. Include delegation_id for mango.issues.delegate and check subject_test, disposition and review_mode. authority.first_yes says that the policy allows it but the owner is asked first, because they gave no lasting yes to this kind of mail. The company policy still applies.',
    scope: 'campaigns:read',
    readOnly: true,
    untrusted: true,
    classes: ['standard'],
    clauses: ['CAMP-004'],
    inputSchema: {
      type: 'object',
      properties: { campaign_id: { type: 'string', minLength: 1, maxLength: 200, description: 'The draft, from mango.issues.draft or mango.newsletter.report; the most recently changed draft when left out.' } },
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    async run(args, ctx) {
      const work = desk()
      const id = typeof args.campaign_id === 'string' ? args.campaign_id
        : (await ctx.db.prepare("SELECT id FROM campaigns WHERE state='draft' ORDER BY updated_at DESC, id DESC LIMIT 1").first<{ id: string }>())?.id
      if (!id) throw new ToolRefusal('invalid_arguments', 'No draft is waiting.', { field: 'campaign_id', reason: 'missing', next: 'Check the original campaign_id in mango.newsletter.report with existing access or ask the owner.' })
      const review = await work.review(id, ctx)
      if (!review) throw new ToolRefusal('invalid_arguments', 'No campaign has this campaign_id.', { field: 'campaign_id', reason: 'No campaign has this campaign_id.', next: 'Verify the exact campaign_id with mango.newsletter.report or the owner.' })
      return { result: review }
    },
  })
}
