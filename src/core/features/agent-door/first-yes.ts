import type { PolicyState, Runtime, ToolContext } from '../../../vendor/base/agent-door/types.ts'
import type { Decision } from '../../../vendor/base/agent-door/policy/decide.ts'
import { activeStanding, standingApplies } from '../../../vendor/base/agent-door/standing.ts'

/** Whether the door would stop this send for the owner's first yes, although the policy lets it run. `kind` is what the
 * sending tool's own `standing.kind` answers for the call, or null when the call sends nothing. */
export async function waitsForFirstYes(rt: Runtime, ctx: ToolContext, state: PolicyState, tool: string, kind: string | null, decision: Pick<Decision, 'result'>) {
  const call = { seed: rt.options.seed, specialist: ctx.agent.specialist ?? null, agent: ctx.agent.id }
  return !!kind && standingApplies(rt.tools.find(item => item.name === tool), kind, state.document, decision, call)
    && !await activeStanding(rt, state, kind)
}
