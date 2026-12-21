import type { Platform } from '@/core/shared/platform'
import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import type { NewsletterDesk } from './newsletter-desk'

const instant = { type: 'string', format: 'date-time' }
const optionalTime = { anyOf: [instant, { type: 'null' }] }
const welcomeNote = 'Recorded copies only. Missing history is unknown. A due time is a plan, an attempt may be uncertain, and acceptance is not delivery. No permission or authority to retry.'
const note = 'Current recorded evidence only. A missing block proves nothing. No permission, delivery, past eligibility or personal attribution follows.'

const copyFields = {
  revision_in_snapshot: { type: 'integer' }, version: { type: 'integer' }, step: { type: 'integer' },
  run_state: { enum: ['live', 'paused', 'retired'] }, attempts: { type: 'integer' },
  disposition: { enum: ['queued', 'handoff-unknown', 'handed-off', 'accepted', 'delivered', 'bounced', 'skipped', 'failed'] },
  due_at: optionalTime, next_attempt_at: optionalTime, deadline_at: instant, first_attempt_at: optionalTime,
  handoff_started_at: optionalTime, handed_off_at: optionalTime, provider_accepted_at: optionalTime,
  delivered_at: optionalTime, suppressed_at: optionalTime, message_unsubscribed_at: optionalTime,
  bounced_at: optionalTime, terminal_at: optionalTime, updated_at: instant,
}
const welcomeCopy = { type: 'object', properties: copyFields, required: Object.keys(copyFields), additionalProperties: false }

export function subscriberRead(welcome: boolean, desk: () => NewsletterDesk, installation: Platform['agentInstallation'],
  retain: (check: () => Promise<boolean>) => void) {
  const references = new WeakMap<object, { list: string; subscriber: string }>()
  return defineTool({
    name: welcome ? 'mango.subscribers.welcome' : 'mango.subscribers.preference',
    title: welcome ? 'Inspect one known subscriber’s welcome timing' : 'Check one known subscriber’s email preference',
    description: welcome
      ? 'Use welcome:read and the owner’s separate welcome-reference pair for one known newsletter reader. Compare each email due_at with your private UTC window. Revision numbers are response-local. Never infer permission or retry.'
      : 'Use preferences:read with the paired list_ref and subscriber_ref issued by the owner for this agent, client and consent on one native email consent record. Current evidence only. No address lookup, recipient attribution or permission to send.',
    scope: welcome ? 'welcome:read' : 'preferences:read',
    readOnly: true,
    classes: ['sensitive'],
    clauses: welcome ? ['FLOW-013', 'SURFACE-007'] : ['CONT-004', 'CONT-006', 'CONT-016', 'SURFACE-007'],
    inputSchema: {
      type: 'object',
      properties: {
        // The shared door ignores undeclared fields. Explicitly reject address input.
        ...(welcome ? { email: false, address: false } : {}),
        list_ref: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
        subscriber_ref: { type: 'string', maxLength: 2048, pattern: '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{64,}[.][A-Za-z0-9_-]{43}$' },
      },
      required: ['list_ref', 'subscriber_ref'],
      additionalProperties: false,
    },
    outputSchema: {
      type: 'object',
      oneOf: [
        { required: ['status'], properties: { status: { enum: ['resume_required', 'unavailable'] } }, additionalProperties: false },
        welcome ? {
          required: ['status', 'as_of', 'channel', 'copies', 'truncated', 'note'],
          properties: {
            status: { const: 'available' }, as_of: instant, channel: { const: 'email' }, note: { const: welcomeNote },
            truncated: { type: 'boolean' },
            copies: { type: 'array', maxItems: 100, items: welcomeCopy },
          },
          additionalProperties: false,
        } : {
          required: ['status', 'as_of', 'preference', 'suppression', 'other_restriction', 'paused_until', 'note'],
          properties: {
            status: { const: 'available' }, as_of: instant, note: { const: note },
            preference: {
              type: 'object', required: ['state', 'source', 'at'], additionalProperties: false,
              properties: {
                state: { enum: ['unsubscribed', 'confirmed_subscription', 'unknown'] },
                source: { enum: ['sender_topic', 'email_opt_out', 'confirmation_required_consent', 'mango_reconfirmation', null] },
                at: optionalTime,
              },
            },
            suppression: {
              type: ['object', 'null'], required: ['source', 'at'], additionalProperties: false,
              properties: { source: { enum: ['email_suppression', 'channel_status'] }, at: optionalTime },
            },
            other_restriction: { type: 'boolean' }, paused_until: optionalTime,
          },
          additionalProperties: false,
        },
      ],
    },
    summary: () => ({ items: [welcome ? 'Read recorded welcome copies for one newsletter reader' : 'Read current evidence for one email list preference'] }),
    classify(args) {
      // The door binds requestState to the original input digest first. It saves
      // these working arguments on hold, so retain the pair only in this request.
      // Reclassification after a wait must preserve that in-memory pair.
      if (typeof args.list_ref === 'string' && typeof args.subscriber_ref === 'string') {
        references.set(args, { list: args.list_ref, subscriber: args.subscriber_ref })
        delete args.list_ref
        delete args.subscriber_ref
      }
      return [{ class: 'sensitive', facts: { measure: 1, kind: welcome ? 'subscriber_welcome' : 'subscriber_preference' } }]
    },
    async run(args, ctx) {
      // The person approval endpoint persists its execution receipt. Leave the
      // private read to the freshly authorized MCP continuation with requestState.
      const pair = references.get(args)
      if (!pair) return { result: { status: 'resume_required' } }
      if (ctx.door !== 'mcp' || !installation || !ctx.clientId || !ctx.consent) return { result: { status: 'unavailable' } }
      const reader = { sponsor: ctx.person.id, agent: ctx.agent.id, client: ctx.clientId, consent: ctx.consent }
      const answer = await desk().services.audienceService.preferenceEvidence.read(
        installation, reader, pair.list, pair.subscriber, ctx.now(), welcome)
      if (!answer) return { result: { status: 'unavailable' } }
      retain(answer.current)
      return { result: { status: 'available', ...answer.evidence, note: welcome ? welcomeNote : note } }
    },
  })
}
