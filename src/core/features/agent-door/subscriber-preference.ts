import type { Platform } from '@/core/shared/platform'
import { sha256 } from '@/core/shared/ids'
import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import type { NewsletterDesk } from './newsletter-desk'

export function subscriberPreference(desk: () => NewsletterDesk, installation?: Platform['agentInstallation']) {
  const references = new WeakMap<object, { list: string; subscriber: string }>()
  return defineTool({
    name: 'mango.subscribers.preference',
    title: 'Check one known subscriber’s email preference',
    description: 'Use preferences:read with the paired list_ref and subscriber_ref from an owner-authorized native email consent record. Current evidence only. No address lookup, recipient attribution or permission to send.',
    scope: 'preferences:read',
    readOnly: true,
    classes: ['sensitive'],
    clauses: ['CONT-004', 'CONT-006', 'CONT-016', 'SURFACE-007'],
    inputSchema: {
      type: 'object',
      properties: {
        list_ref: { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' },
        subscriber_ref: { type: 'string', maxLength: 2048, pattern: '^[A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{64,}[.][A-Za-z0-9_-]{43}$' },
      },
      required: ['list_ref', 'subscriber_ref'],
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    async classify(args) {
      // Base binds requestState to the original input digest before classification.
      // Its read summaries retain the working arguments. Keep only a commitment
      // there, even on repeated classification after waiting for the decision lock.
      const subscriber = args.subscriber_ref as string
      if (subscriber.includes('.')) {
        const list = args.list_ref as string
        references.set(args, { list, subscriber })
        args.subscriber_ref = await sha256(JSON.stringify([list, subscriber]))
        delete args.list_ref
      }
      return [{ class: 'sensitive', facts: { measure: 1, kind: 'subscriber_preference' } }]
    },
    async run(args, ctx) {
      // The person approval endpoint persists its execution receipt. Leave the
      // private read to the freshly authorized MCP continuation with requestState.
      const pair = references.get(args)
      if (!pair) return { result: { status: 'resume_required' } }
      // An approval belongs to the grant under which it was requested.
      if (ctx.approvers.length && !await ctx.db.prepare(`SELECT 1 FROM agent_door_audit
        WHERE id=? AND json_extract(row,'$.consent')=? AND json_extract(row,'$.client_id') IS ?`)
        .bind(ctx.operationId, ctx.consent ?? null, ctx.clientId ?? null).first()) {
        return { result: { status: 'unavailable' } }
      }
      const evidence = installation && ctx.consent && await desk().services.audienceService.preferenceEvidence.read(
        installation, ctx.person.id, ctx.agent.id, pair.list, pair.subscriber, ctx.now())
      return { result: evidence ? { status: 'available', ...evidence,
        note: 'Current recorded evidence only. A missing block proves nothing. No permission, delivery, past eligibility or personal attribution follows.' }
        : { status: 'unavailable' } }
    },
  })
}
