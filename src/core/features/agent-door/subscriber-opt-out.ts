import { nativeBatch } from './native-batch'
import { invalid, standard } from './form-record'
import type { NewsletterDesk } from './newsletter-desk'
import { address } from './reader-status'
import { defineTool } from '../../../vendor/base/agent-door/index.ts'

/** How the reader asked. Codes only, so a call can never store the reader's own words. */
export const asked = {
  email: 'The reader asked by email',
  support: 'The reader asked in a support message',
  phone: 'The reader asked by phone',
  in_person: 'The reader asked in person',
}

export const subscriberOptOut = (desk: () => NewsletterDesk) => defineTool({
  name: 'mango.subscribers.unsubscribe',
  title: 'Take a reader off the email list',
  description: 'Record that a reader asked to stop getting email. Pass the address they wrote from and how they asked. It stops all marketing email to that address, including issues already scheduled. It cannot subscribe anybody or undo an opt-out. Repeating it changes nothing. The answer is the same for every valid address and never says whether Mango knew it.',
  scope: 'preferences:write',
  readOnly: false,
  classes: ['standard'],
  clauses: ['CONT-004', 'CONT-008'],
  inputSchema: {
    type: 'object',
    properties: {
      email: { type: 'string', minLength: 3, maxLength: 320, description: 'The one address to stop writing to.' },
      reason: { type: 'string', enum: Object.keys(asked), description: 'How the reader asked.' },
    },
    required: ['email', 'reason'],
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  classify: standard,
  // Only the owner's decision page shows this. Erasure redacts it with the saved call.
  // The wording is the same for every address, so a changed summary can never tell the agent who is on the list.
  summary: args => ({
    target: { name: 'Stop email to', email: args.email as string },
    items: [asked[args.reason as keyof typeof asked],
      'Approving stops email from the moment you approve. It also ends any sign-up this reader made after the request, so check the reader first if the request has waited'],
  }),
  async run(args, ctx) {
    const { audienceService } = desk().services
    const reason = args.reason as keyof typeof asked
    const reader = await audienceService.recordedEmailOptOut(await address(ctx.db, args.email))
    if (!reader) throw invalid('Pass one valid email address.')
    if (!reader.stands) {
      const now = new Date(ctx.now()), id = 'agent-opt-out:' + ctx.operationId
      // The audit entry commits only while the owner's and agent's authority holds. The opt-out follows it.
      await nativeBatch(ctx)([ctx.db.prepare(`INSERT INTO lifecycle_audit_entries
        (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
        VALUES(?1,?1,'agent',?2,'contact.opt-out-recorded',?3,?4,json_object('channel','email','reason',?5),?6,?6)`)
        .bind(id, ctx.agent.id, reader.contactId ? 'contact' : 'opt-out', reader.contactId ?? ctx.operationId, reason, now.getTime())])
      await audienceService.recordChannelOptOut({ destination: reader.destination, channel: 'email',
        reason: 'operator-recorded-opt-out', detail: `${asked[reason]}. Recorded by an agent.`, occurredAt: now, stableId: id })
    }
    return { result: { status: 'opted_out', channel: 'email',
      note: 'Mango sends no marketing email to this address. Only the reader can join again, by signing up and confirming. '
        + 'This does not say whether the address was on the list. Do not tell the reader it was; mango.subscribers.status can tell you.' } }
  },
})
