import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { newsletterComparison, type Issue } from '../insights/newsletter-comparison'
import { pendingErasure } from '../audience/erasure/maintenance'
import type { NewsletterDesk } from './newsletter-desk'
import type { Release } from './approved-read'
import { revisionInput } from './newsletter-evidence'

const scope = 'reports:comparison'
// One default history page. Each revision can return 11 groups (total,
// sample, eight variants and remainder), in both text and structured JSON.
const maxRevisions = 5

export const issueComparison = (desk: () => NewsletterDesk,
  retain: (scope: string, current: () => Promise<boolean>) => void, release: Release) => defineTool({
  name: 'mango.issues.compare',
  title: 'Compare newsletter handoffs',
  description: `Pass 1 to ${maxRevisions} distinct campaign_id and revision_id pairs in revisions for approved single emails. One snapshot in request order, with null for each unmatched pair. Compare frozen targets, first checks, attempts, refusals and accepted recipients by sample, variant and remainder. Aggregate counts and UTC times only.`,
  scope,
  readOnly: true,
  classes: ['standard'],
  clauses: ['AUD-004', 'AUD-005', 'AUD-007', 'SEND-004', 'EXP-001', 'SURFACE-007'],
  inputSchema: {
    type: 'object',
    properties: { revisions: { type: 'array', items: revisionInput, minItems: 1, maxItems: maxRevisions, uniqueItems: true } },
    required: ['revisions'],
    additionalProperties: false,
  },
  outputSchema: {
    type: 'object', required: ['as_of', 'revisions', 'note'], additionalProperties: false,
    properties: {
      as_of: { type: 'string', format: 'date-time' },
      revisions: { type: 'array', items: { type: ['object', 'null'] }, minItems: 1, maxItems: maxRevisions },
      note: { type: 'string' },
    },
  },
  summary: () => ({ items: ['Read newsletter comparison counts'] }),
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args, ctx) {
    const revisions = await newsletterComparison(desk().services.database, args.revisions as Issue[])
    // Keep the native reporting fence in the door’s post-audit authority check.
    retain(scope, async () => !await pendingErasure(ctx.db))
    const snapshot = {
      as_of: new Date(ctx.now()).toISOString(),
      revisions,
      note: 'In request order. Null revision means no matching approved single email. Null counts mean incomplete evidence. '
        + 'as_of is read completion (UTC). Acceptance, delivery and uncertainty reflect retained evidence then, including late reconciliation. '
        + 'Which outcomes were known at approval, first check or attempt is unknown. First check times are unknown. '
        + 'first_attempt_window bounds recorded first attempt starts, excluding retries, and is null if absent or incomplete. '
        + 'First checks can precede retries and frequency skips. Attempts include retries. Refusals require recorded rejection. Check outcome_gaps before interpreting zeros. '
        + 'An ID-less acceptance can also be handoff_unknown. Save this private snapshot at decision time. Never join recipients, infer identity, permission, delivery or absence of contact, or resend from these counts.' }
    if (!ctx.approvers.length) return { result: snapshot }
    // The yes names the issues. Each collection reads their counts anew, so none are kept with it.
    release(snapshot)
    return { result: { as_of: snapshot.as_of, revisions: revisions.map(() => null), note: 'Approved. Collect the counts with requestState.' } }
  },
})
