import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import type { NewsletterDesk } from './newsletter-desk.ts'

/** What still stops a draft from being approved and sent: the review page's own approval checks. */
export function issueReview(desk: () => NewsletterDesk) {
  return defineTool({
    name: 'mango.issues.review',
    title: 'Review what stops a send',
    description: 'Run a draft\'s approval checks, as the owner\'s review page does, and read what still stops it from being approved and sent: '
      + 'each blocker in plain words with its next step, the advisories, how many checks passed and how many subscribers it would reach. '
      + 'Blockers such as the mail provider, the postal address and sender verification are the owner\'s to clear. Changes nothing the owner wrote.',
    scope: 'campaigns:read',
    readOnly: true,
    classes: ['standard'],
    clauses: ['CAMP-004'],
    inputSchema: {
      type: 'object',
      properties: { campaign_id: { type: 'string', minLength: 1, maxLength: 200, description: 'The draft, from mango.issues.draft or mango.newsletter.report.' } },
      required: ['campaign_id'],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    async run(args) {
      const review = await desk().review(String(args.campaign_id))
      if (!review) throw new ToolRefusal('invalid_arguments', 'No campaign has this campaign_id.', { field: 'campaign_id', reason: 'No campaign has this campaign_id.' })
      return { result: review }
    },
  })
}
