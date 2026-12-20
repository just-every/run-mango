import { answered } from './policy/document.ts'
import { policyRefusal } from './policy-store.ts'
import { hasToolScope } from './principal.ts'
import type { PolicyState, Principal, Runtime, ToolContext, ToolDefinition } from './types.ts'
import { rpcError, type Rpc } from './wire.ts'

export type DiscoveryPrincipal = Pick<ToolContext, 'person' | 'agent' | 'scopes' | 'consent' | 'clientId'> & Readonly<Pick<Principal, 'source'>>

// Keep the MCP extension with the door. The CLI also consumes types.ts on its own.
declare module './types.ts' {
  interface AgentDoorOptions {
    /** Return the full names to keep in discovery. Calls still require native authorization. */
    filterTools?(principal: DiscoveryPrincipal, names: readonly string[]): readonly string[] | Promise<readonly string[]>
  }
}

/** Only the seed can narrow this principal's view further. Never use it for calls. */
export async function listedTools(rt: Runtime, state: PolicyState, principal: Principal): Promise<ToolDefinition[] | null> {
  if (policyRefusal(rt, state, [])) return []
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
