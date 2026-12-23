import type { Platform } from '@/core/shared/platform'
import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { welcomeReaderLimit } from '../audience/welcome-readers'
import type { NewsletterDesk } from './newsletter-desk'

const instant = { type: 'string', format: 'date-time' }
const optionalTime = { anyOf: [instant, { type: 'null' }] }
const copyFields = {
  revision_in_snapshot: { type: 'integer' }, version: { type: 'integer' }, step: { type: 'integer' },
  run_state: { enum: ['live', 'paused', 'retired'] }, attempts: { type: 'integer' },
  disposition: { enum: ['queued', 'handoff-unknown', 'handed-off', 'accepted', 'delivered', 'bounced', 'skipped', 'failed'] },
  projected_due_at: optionalTime, outcome_unconfirmed: { type: 'boolean' },
  due_at: optionalTime, next_attempt_at: optionalTime, deadline_at: instant, first_attempt_at: optionalTime,
  handoff_started_at: optionalTime, handed_off_at: optionalTime, provider_accepted_at: optionalTime,
  delivered_at: optionalTime, suppressed_at: optionalTime, message_unsubscribed_at: optionalTime,
  bounced_at: optionalTime, complained_at: optionalTime, terminal_at: optionalTime, updated_at: instant,
}
const welcomeCopy = { type: 'object', properties: copyFields, required: Object.keys(copyFields), additionalProperties: false }

const subscriberReads = {
  welcome: {
    name: 'mango.subscribers.welcome',
    title: 'Inspect one known subscriber’s welcome timing',
    description: 'Use welcome:read with welcome_ref and one original reader position (1-based). Reuse the delegation for later checks. Compare queued due_at with your private UTC window. Projected times are estimates. Revision ordinals apply only within this snapshot.',
    scope: 'welcome:read',
    clauses: ['FLOW-013', 'SURFACE-007'],
    summary: 'Read recorded welcome copies for one newsletter reader',
    kind: 'subscriber_welcome',
    note: 'Only recorded copies under this authority. Missing history is unknown. Scheduled times prove no handoff. An attempt may be uncertain. Acceptance proves no delivery. No permission to send or retry.',
    fields: {
      channel: { const: 'email' }, history: { enum: ['observed', 'unknown'] },
      truncated: { type: 'boolean' }, copies: { type: 'array', maxItems: 100, items: welcomeCopy },
    },
  },
  preference: {
    name: 'mango.subscribers.preference',
    title: 'Check one known subscriber’s email preference',
    description: 'Use preferences:read with the paired list_ref and subscriber_ref issued by the owner for this agent, client and consent on one native email consent record. Current evidence only. No address lookup, recipient attribution or permission to send.',
    scope: 'preferences:read',
    clauses: ['CONT-004', 'CONT-006', 'CONT-016', 'SURFACE-007'],
    summary: 'Read current evidence for one email list preference',
    kind: 'subscriber_preference',
    note: 'Current recorded evidence only. A missing block proves nothing. No permission, delivery, past eligibility or personal attribution follows.',
    fields: {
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
  },
  confirmation: {
    name: 'mango.subscribers.confirmation',
    title: 'Inspect one signup confirmation handoff',
    description: 'Use confirmations:read and a separate owner confirmation-reference pair bound to this agent, client and consent for one newsletter capture. If unavailable, report unknown. Resolving gaps requires independently authorized history. No delivery proof or resend.',
    scope: 'confirmations:read',
    clauses: ['FORM-001', 'FORM-004', 'SURFACE-007'],
    summary: 'Read one signup confirmation handoff',
    kind: 'signup_confirmation',
    note: 'One retained request. Attempts count handoffs. People and delivery are unknown. Null means unknown. Acceptance grants no permission. For gaps require independently authorized transport or confirmation history. Never retry from this read.',
    fields: {
      surface: { enum: ['subscribe', 'published_page'] }, captured_at: optionalTime, requested_at: optionalTime,
      transport: { enum: ['accepted', 'rejected', 'uncertain', 'deferred', 'unknown'] }, attempts: { enum: [0, 1, null] },
      attempt_started_at: optionalTime, acceptance_recorded_at: optionalTime, deferred_at: optionalTime, confirmed_at: optionalTime,
    },
  },
}

const reads = {
  ...subscriberReads,
  trace: {
    ...subscriberReads.confirmation,
    name: 'mango.subscribers.trace',
    title: 'Trace one known newsletter form confirmation',
    description: 'Use explicit confirmations:trace for one /subscribe formReceipt already held from signup. Pass it as form_receipt with the original embedded flag. Missing or ambiguous evidence stays unknown. No address lookup, delivery proof or resend.',
    scope: 'confirmations:trace',
    clauses: ['FORM-001', 'SURFACE-007'],
    summary: 'Trace one signup confirmation by form receipt',
    fields: { ...subscriberReads.confirmation.fields, surface: { const: 'subscribe' } },
  },
}
type Selector =
  | { welcome: string; position: number }
  | { kind: 'preference' | 'confirmation'; list: string; subscriber: string }
  | { receipt: string; embedded: boolean }

/** All that an approved read about one reader leaves in the door's records: that its answer has to be collected. */
const collect = { status: 'resume_required' }

/** Puts the fresh evidence of an approved read into the answer the door let through. The door compares such a read with
 * what it stored at the yes, and it stores nothing about a reader. So the evidence travels beside it, for one request. */
export async function withReaderEvidence(response: Response, evidence: Record<string, unknown> | undefined) {
  if (!evidence || !response.headers.get('content-type')?.includes('application/json')) return response
  const body = await response.clone().json<{ result?: { isError?: boolean; structuredContent?: Record<string, unknown>; content?: { type: string; text?: string }[] } }>()
  const { result } = body
  if (!result || result.isError || result.structuredContent?.status !== collect.status) return response
  result.structuredContent = { ...result.structuredContent, ...evidence }
  result.content = [{ type: 'text', text: JSON.stringify(result.structuredContent) }, ...(result.content ?? []).slice(1)]
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify(body), { status: response.status, headers })
}

export function subscriberEvidence(desk: () => NewsletterDesk, installation: Platform['agentInstallation'], key: keyof typeof reads,
  retain: (scope: string, current: () => Promise<boolean>) => void, release: (evidence: Record<string, unknown>) => void) {
  const { name, title, description, scope, clauses, kind, note, summary, fields } = reads[key]
  const references = new WeakMap<object, Selector>()
  return defineTool({
    name, title, description, scope, clauses,
    readOnly: true,
    classes: ['sensitive'],
    inputSchema: key === 'trace' ? {
      type: 'object',
      properties: {
        form_receipt: { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' },
        embedded: { type: 'boolean' },
      },
      required: ['form_receipt', 'embedded'],
      additionalProperties: false,
    } : key === 'welcome' ? {
      type: 'object',
      properties: {
        welcome_ref: { type: 'string', pattern: '^wr_[A-Za-z0-9_-]{43}$' },
        position: { type: 'integer', minimum: 1, maximum: welcomeReaderLimit },
        // The shared door drops undeclared fields. Reject mixed selectors explicitly.
        email: false, address: false, list_ref: false, subscriber_ref: false,
      },
      required: ['welcome_ref', 'position'],
      additionalProperties: false,
    } : {
      type: 'object',
      properties: {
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
        {
          required: ['status', 'as_of', ...Object.keys(fields), 'note'],
          properties: { status: { const: 'available' }, as_of: instant, note: { const: note }, ...fields },
          additionalProperties: false,
        },
      ],
    },
    summary: () => ({ items: [summary] }),
    classify(args) {
      // The door binds requestState to the original input digest first. It saves
      // these working arguments on hold, so retain selectors only in this request.
      // Reclassification after a wait must preserve that selector.
      if (key === 'trace') {
        if (typeof args.form_receipt === 'string' && typeof args.embedded === 'boolean') {
          references.set(args, { receipt: args.form_receipt, embedded: args.embedded })
          delete args.form_receipt
          delete args.embedded
        }
      } else if (key === 'welcome') {
        if (typeof args.welcome_ref === 'string' && typeof args.position === 'number') {
          references.set(args, { welcome: args.welcome_ref, position: args.position })
          delete args.welcome_ref
          delete args.position
        }
      } else if (typeof args.list_ref === 'string' && typeof args.subscriber_ref === 'string') {
        references.set(args, { kind: key, list: args.list_ref, subscriber: args.subscriber_ref })
        delete args.list_ref
        delete args.subscriber_ref
      }
      return [{ class: 'sensitive', facts: { measure: 1, kind } }]
    },
    async run(args, ctx) {
      // The person approval endpoint persists its execution receipt. Leave the
      // private read to the freshly authorized MCP continuation with requestState.
      const selector = references.get(args)
      if (!selector) return { result: collect }
      if (ctx.door !== 'mcp' || !installation || !ctx.clientId || !ctx.consent) return { result: { status: 'unavailable' } }
      const reader = { sponsor: ctx.person.id, agent: ctx.agent.id, client: ctx.clientId, consent: ctx.consent }
      const audience = desk().services.audienceService
      const answer = 'receipt' in selector
        ? await audience.confirmationEvidence.trace(installation, reader, selector.receipt, selector.embedded, ctx.now())
        : 'welcome' in selector
        ? await audience.welcomeEvidence.named(installation, reader, selector.welcome, selector.position, ctx.now())
        : await audience[`${selector.kind}Evidence`].read(installation, reader, selector.list, selector.subscriber, ctx.now())
      if (!answer) return { result: { status: 'unavailable' } }
      retain(scope, answer.current)
      const evidence = { status: 'available', ...answer.evidence, note }
      if (!ctx.approvers.length) return { result: evidence }
      release(evidence)
      return { result: collect }
    },
  })
}
