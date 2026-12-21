import { nativeBatch } from './native-batch'
import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { revisionInput } from './newsletter-evidence.ts'
import type { NewsletterDesk } from './newsletter-desk.ts'

export const issueCancel = (desk: () => NewsletterDesk) => defineTool({
  name: 'mango.issues.cancel',
  title: 'Cancel remaining newsletter deliveries',
  description: 'Stop your own agent schedule using its exact campaign_id and revision_id. Requires campaigns:cancel. Cannot recall handoffs. Check cancelled before drafting a replacement and reconcile unknown outcomes first.',
  scope: 'campaigns:cancel',
  readOnly: false,
  classes: ['live'],
  clauses: ['CAMP-009', 'SURFACE-006'],
  inputSchema: revisionInput,
  outputSchema: { type: 'object' },
  async target(args, ctx) {
    const revision = await ctx.db.prepare('SELECT id FROM campaign_revisions WHERE campaign_id=? AND id=?')
      .bind(args.campaign_id, args.revision_id).first<{ id: string }>()
    return revision && { kind: 'campaign-revision', id: revision.id }
  },
  classify: args => [{ class: 'live', facts: { measure: 1, service: 'email:' + args.campaign_id } }],
  summary: args => ({ target: { id: args.revision_id as string, name: 'Cancel remaining newsletter deliveries' },
    items: [desk().reviewUrl(args.campaign_id as string), 'This permanently stops unsent work. It cannot recall a handoff.'] }),
  async run(args, ctx) {
    const work = desk()
    const campaignId = args.campaign_id as string, revisionId = args.revision_id as string
    const cancelled = await work.repository.cancelCampaign(campaignId, ctx.agent.id, new Date(ctx.now()), {
      batch: nativeBatch(ctx), revisionId, operationId: ctx.operationId, sponsor: ctx.person.id,
      installation: work.services.lifecycleRuntime.platform.agentInstallation,
    })
    return { result: { campaign_id: campaignId, revision_id: revisionId, cancelled,
      next: cancelled ? 'Use mango.newsletter.report with campaign_id and reports:read. Match revision_id and check cancellation_skips and handoff_unknown. Reconcile with the owner. Never resend uncertain deliveries.'
        : 'No change. Check the active revision, authority and state. Only your own agent schedule can be cancelled here.' } }
  },
})
