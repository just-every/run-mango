import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { campaignEligibility } from '../insights/campaign-eligibility'
import { confirmationOutcomes } from '../audience/confirmation-outcomes'
import { signupCapacity } from '../audience/signup-capacity'
import { signupFormsReport } from '../insights/signup-forms-report'
import type { NewsletterDesk } from './newsletter-desk.ts'

export const revisionInput = {
  type: 'object' as const,
  properties: {
    campaign_id: { type: 'string', minLength: 1, maxLength: 200 },
    revision_id: { type: 'string', minLength: 1, maxLength: 200 },
  },
  required: ['campaign_id', 'revision_id'],
  additionalProperties: false,
}

export const issueEligibility = (desk: () => NewsletterDesk) => defineTool({
  name: 'mango.issues.eligibility',
  title: 'Compare email approval and dispatch',
  description: 'Pass campaign_id and revision_id from the schedule or report. Compare frozen atApproval with each step’s first checks and recordedAcceptances. Missing evidence stays null. No recipient details.',
  scope: 'reports:eligibility',
  readOnly: true,
  classes: ['standard'],
  clauses: ['AUD-005', 'AUD-007', 'SURFACE-007'],
  inputSchema: revisionInput,
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args) {
    const evidence = await campaignEligibility(desk().services.database, args.campaign_id as string, args.revision_id as string)
    return { result: { evidence, note: evidence
      ? 'atDispatch requires complete first checks. Unchecked cancellations stay unknown. pending counts queued and uncertain steps. recordedAcceptances counts acceptance timestamps, including a 202 without a message ID even while uncertain. Delivery can be recorded first. Never infer resend safety.'
      : 'No approved email evidence for this campaign and revision. Check both IDs.' } }
  },
})

export const signupReport = defineTool({
  name: 'mango.forms.report',
  title: 'Read newsletter signup counts',
  description: 'All recorded hosted and embedded /subscribe views, submissions, refusals, captures, confirmations and current signup allowances. '
    + 'confirmation_mail counts confirmation emails that failed, whose outcome is unknown or that still wait, with what to do next. Use mango.audiences.list for distinct confirmed opt-ins.',
  scope: 'forms:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['FORM-001', 'SURFACE-007'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, ctx) {
    const [{ breakdown }, capacity, mail] = await Promise.all([signupFormsReport(ctx.db, ctx.now()), signupCapacity(ctx.db), confirmationOutcomes(ctx.db, ctx.now())])
    const next = [
      ...(mail.failed ? ['failed: these readers got no confirmation email. Ask the owner to check the mail provider’s log and Settings → Sending connection for the cause. '
        + 'They can sign up again. In Audience each one’s contact history says what happened.'] : []),
      ...(mail.outcome_unknown ? ['outcome_unknown: the email may or may not have arrived, and Mango never sends it twice. Ask the owner to look for “confirmation delivery could not be established” or “answer was lost” in the contact history in Audience '
        + 'and to check the mail provider’s log. If it never went out and the reader asks, the owner can record their permission under Audience → Add a contact by hand. Do not add or resend for them.'] : []),
      ...(mail.waiting ? ['waiting: nothing to do. Mango sends these by itself within a day, or counts them as failed.'] : []),
    ]
    // Project only counts. Never forward stored dimension values or purchase data.
    const forms = ['/subscribe', 'Embedded /subscribe'].map(page => {
      const rows = breakdown.filter(row => row.page === page)
      const sum = (field: 'views' | 'submissions' | 'captures' | 'confirmationRequests' | 'confirmations' | 'refusals') =>
        rows.reduce((total, row) => total + row[field], 0)
      return { page, views: sum('views'), submissions: sum('submissions'), captures: sum('captures'),
        confirmation_requests: sum('confirmationRequests'), confirmations: sum('confirmations'), refusals: sum('refusals') }
    })
    return { result: { forms, confirmation_mail: { ...mail, next }, allowances: capacity.levels, confirmations_per_destination_per_day: capacity.destinationPerDay,
      note: 'refusals counts signups stopped by an allowance, never mail. confirmation_mail counts addresses by their latest signup, over every public form, page, popup, kiosk and paid checkout. '
        + 'A later provider event, relay answer or confirmation corrects it. Erased people are left out. Recorded events across all time. Confirmation requests count captures requiring confirmation. These are not distinct subscribers or permission to send.' } }
  },
})
