import { defineTool, type ToolContext, type ToolDefinition } from '../../../vendor/base/agent-door/index.ts'
import type { Platform } from '@/core/shared/platform'
import { readStops, STOP_CALLS, STOP_SCOPES } from '../company-stops/company-stops'
import { heardStops } from '../company-stops/read'
import { takeStops } from '../company-stops/take'
import { standard } from './form-record'
import { nativeBatch } from './native-batch'

type Schema = ToolDefinition['inputSchema']
const shape = ({ input, output, ...words }: typeof STOP_CALLS.read | typeof STOP_CALLS.take) => ({ ...words, untrusted: true, classes: ['standard' as const],
  clauses: ['CONT-004', 'CONT-006', 'CONT-013', 'CONT-027'], inputSchema: input as unknown as Schema, outputSchema: output as unknown as Schema, classify: standard })

/** The two calls every tool of the company has, so one stop reaches all of them. */
export const companyStops = (platform: Platform) => {
  const salt = platform.config.contactHashSalt
  const heard = (ctx: ToolContext, since: unknown, without?: ReadonlySet<string>) => heardStops(ctx.db, salt, typeof since === 'string' ? since : '', without)
  return [
    defineTool({ name: 'mango.stops.read', scope: STOP_SCOPES.read, readOnly: true, ...shape(STOP_CALLS.read),
      run: async (args, ctx) => ({ result: await heard(ctx, args.since) }) }),
    defineTool({ name: 'mango.stops.take', scope: STOP_SCOPES.take, readOnly: false, ...shape(STOP_CALLS.take),
      summary: args => ({ target: { name: 'People who told the company to stop' },
        items: [`Approving ends all marketing from Mango to ${(args.stops as unknown[]).length} addresses, by email and text. It adds no reader and lifts no stop`] }),
      async run(args, ctx) {
        const { stops, unreadable } = readStops(args.stops as unknown[], ctx.now())
        // The audit entry commits only while the owner's and agent's authority holds, together with the stops.
        const taken = await takeStops(ctx.db, salt, ctx.now(), stops, statements => nativeBatch(ctx)([ctx.db.prepare(`INSERT INTO lifecycle_audit_entries
          (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at)
          VALUES(?1,?1,'agent',?2,'contact.company-stops-taken','opt-out',?3,json_object('given',?4),?5,?5)`)
          .bind(`company-stops:${ctx.operationId}`, ctx.agent.id, ctx.operationId, stops.length, ctx.now()), ...statements]))
        return { result: { ...taken, unreadable, ...(args.since === undefined ? {} : await heard(ctx, args.since, new Set(stops.map(stop => stop.email)))) } }
      } }),
  ]
}
