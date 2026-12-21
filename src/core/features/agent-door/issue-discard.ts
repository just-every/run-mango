import { nativeBatch } from './native-batch'
import { discardDraft, draftDiscardConflict } from '@/core/features/campaigns/discard-draft'
import { defineTool, ToolRefusal, type AnswerEntry } from '../../../vendor/base/agent-door/index.ts'

/** What a refused discard tells the agent to do next. */
export const discardAnswers: Record<string, AnswerEntry> = {
  draft_not_discardable: { message: draftDiscardConflict,
    next: 'Check this revision with mango.issues.review or ask the owner to verify its history. Keep the original key and arguments. Do not repeat the discard or cancel a schedule to resolve uncertainty.' },
}

export const issueDiscard = defineTool({
  name: 'mango.issues.discard',
  title: 'Discard an unscheduled newsletter draft',
  description: 'Remove a saved draft from the owner’s approval queue and keep it in campaign history. Use campaign_id, revision_id and saved_at from mango.issues.review. Only the current draft of an unscheduled campaign without a booked sponsor can be discarded.',
  scope: 'campaigns:write',
  readOnly: false,
  classes: ['standard'],
  clauses: ['CAMP-001', 'CAMP-002', 'SURFACE-002'],
  inputSchema: {
    type: 'object',
    properties: {
      campaign_id: { type: 'string', minLength: 1, maxLength: 200 },
      revision_id: { type: 'string', minLength: 1, maxLength: 200 },
      saved_at: { type: 'integer', minimum: 0, description: 'The saved revision timestamp from mango.issues.review.' },
    },
    required: ['campaign_id', 'revision_id', 'saved_at'],
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  summary: args => ({ items: [`Discard newsletter draft ${args.campaign_id}`] }),
  async run(args, ctx) {
    const campaignId = args.campaign_id as string
    const discarded = await discardDraft(ctx.db, campaignId, {revisionId: args.revision_id as string, savedAt: args.saved_at as number},
      {type: 'agent', id: ctx.agent.id}, nativeBatch(ctx))
    if (!discarded) throw new ToolRefusal('draft_not_discardable', draftDiscardConflict)
    return { result: { campaign_id: campaignId, state: 'cancelled', discarded: true } }
  },
})
