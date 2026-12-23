import { ToolRefusal, type ToolContext, type ToolDefinition } from '../../../vendor/base/agent-door/index.ts'

/** The one permission under which an answer may tell whether an address the agent holds is on the list. */
const listRead = 'subscribers:read'
const mayKnow = (ctx: ToolContext) => ctx.scopes.includes(listRead)

/** For a call whose answer, or a count read afterwards, would show it. Ask before anything is looked up, so
 * the refusal is the same for every address. */
export function requireListRead(ctx: ToolContext, what: string) {
  if (!mayKnow(ctx)) throw new ToolRefusal('insufficient_scope', `${what} shows which addresses Mango already knows, so it also needs the ${listRead} scope. Nothing was read or changed.`,
    { scope: listRead, next: `Ask the owner to grant ${listRead} as well, in a fresh access request, then call again with a new idempotency_key.` })
}

type Neutral = (args: Record<string, unknown>, ctx: ToolContext) => Promise<Record<string, unknown>> | Record<string, unknown>

/** The call does its work for every agent. Without the permission the agent gets one answer for all addresses:
 * `neutral` may use what was sent and how Mango is set up, never what Mango holds about the reader. */
export const sameForEveryAddress = (tool: ToolDefinition, neutral: Neutral): ToolDefinition => ({
  ...tool,
  description: `${tool.description} Without ${listRead} the work is done all the same, but the answer is one for every address and does not say what became of it.`,
  async run(args, ctx) {
    const answer = await tool.run(args, ctx)
    if (mayKnow(ctx)) return answer
    const { note, ...rest } = await neutral(args, ctx)
    return { result: { ...rest, note: `${note} This answer is the same for every address. ${listRead} lets mango.subscribers.status say how this reader stands.` } }
  },
})
