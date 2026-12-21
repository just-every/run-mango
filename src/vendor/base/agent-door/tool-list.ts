import { answered } from './policy/document.ts'
import { policyRefusal } from './policy-store.ts'
import { hasToolScope } from './principal.ts'
import type { PolicyState, Principal, Runtime, ToolContext, ToolDefinition } from './types.ts'
import { describeTool } from './registry.ts'
import { cache, rpcError, rpcResult, type Rpc } from './wire.ts'

export type DiscoveryPrincipal = Pick<ToolContext, 'person' | 'agent' | 'scopes' | 'consent' | 'clientId'> & Readonly<Pick<Principal, 'source'>>

// Keep the MCP extension with the door. The CLI also consumes types.ts on its own.
declare module './types.ts' {
  interface AgentDoorOptions {
    /** Return the full names to keep in discovery. Calls still require native authorization. */
    filterTools?(principal: DiscoveryPrincipal, names: readonly string[]): readonly string[] | Promise<readonly string[]>
  }
}

export async function toolList(rt: Runtime, state: PolicyState, principal: Principal, rpc: Rpc): Promise<Response> {
  const refusal = policyRefusal(rt, state, [])
  const expired = refusal?.code === 'policy_unavailable' && principal.source === 'business'
  // Disclose a lapse only when it alone hides the list. Never describe a stale tool.
  const tools = refusal && !expired ? [] : await visibleTools(rt, state, principal)
  if (!tools) return listingFailed(rpc)
  if (expired && tools.length) return rpcError(rpc.id, -32000, {
    code: 'policy_unavailable',
    message: "This app's copy of the Business policy expired. More grants or import changes won't help.",
    next: 'Wait for a fresh signed policy from the Business. Then retry tools/list if your held grant is still valid.',
  }, 200)
  return rpcResult(rpc, { ...cache, tools: tools.map(describeTool) })
}

/** Subscriptions can only observe names under current policy. */
export async function listedTools(rt: Runtime, state: PolicyState, principal: Principal): Promise<ToolDefinition[] | null> {
  if (policyRefusal(rt, state, [])) return []
  return visibleTools(rt, state, principal)
}

/** Only the seed can narrow this principal's view further. Never use it for calls. */
async function visibleTools(rt: Runtime, state: PolicyState, principal: Principal): Promise<ToolDefinition[] | null> {
  const candidates = rt.tools.filter(tool => tool.exposure !== 'invoke' && hasToolScope(principal, tool) && tool.classes.every(cls => answered(state.document, cls)))
  if (rt.options.filterTools === undefined || !candidates.length) return candidates

  const { person, agent, scopes, consent, clientId, source } = principal
  const caller = Object.freeze({ person: Object.freeze({ ...person }), agent: Object.freeze({ ...agent }),
    scopes: Object.freeze([...scopes]), consent, clientId, source })
  try {
    const names = await rt.options.filterTools(caller, Object.freeze(candidates.map(tool => tool.name)))
    if (!Array.isArray(names) || names.some(name => typeof name !== 'string')) return null
    const visible = new Set(names)
    return candidates.filter(tool => visible.has(tool.name))
  } catch {
    return null
  }
}

export const listingFailed = (rpc: Rpc) => rpcError(rpc.id, -32603, {
  code: 'tool_discovery_unavailable', message: 'The app could not check which tools are available.',
  next: 'Retry tools/list after the app restores access checks.',
}, 500)
