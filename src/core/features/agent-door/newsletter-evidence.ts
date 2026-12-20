import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { campaignEligibility } from '../insights/campaign-eligibility'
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
  description: 'All recorded hosted and embedded /subscribe views, submissions, refusals, captures, confirmations and current signup allowances. Use mango.audiences.list for distinct confirmed opt-ins.',
  scope: 'forms:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['FORM-001', 'SURFACE-007'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, ctx) {
    const [{ breakdown }, capacity] = await Promise.all([signupFormsReport(ctx.db, ctx.now()), signupCapacity(ctx.db)])
    // Project only counts. Never forward stored dimension values or purchase data.
    const forms = ['/subscribe', 'Embedded /subscribe'].map(page => {
      const rows = breakdown.filter(row => row.page === page)
      const sum = (field: 'views' | 'submissions' | 'captures' | 'confirmationRequests' | 'confirmations' | 'refusals') =>
        rows.reduce((total, row) => total + row[field], 0)
      return { page, views: sum('views'), submissions: sum('submissions'), captures: sum('captures'),
        confirmation_requests: sum('confirmationRequests'), confirmations: sum('confirmations'), refusals: sum('refusals') }
    })
    return { result: { forms, allowances: capacity.levels, confirmations_per_destination_per_day: capacity.destinationPerDay,
      note: 'Recorded events across all time. Confirmation requests count captures requiring confirmation. These are not distinct subscribers or permission to send.' } }
  },
})
