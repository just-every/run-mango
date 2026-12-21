import { validateGraph, type FlowGraph } from './graph'
import { flowStarters } from './starters'

// Interpret the saved edges, never array order or a human label. Other
// native and imported graphs remain editable but cannot run through here.
export function welcomePath(graph: FlowGraph) {
  if (graph.trigger !== flowStarters[0].graph.trigger || graph.goalEvent || graph.relevanceDays
    || validateGraph(graph).length) return
  const nodes = new Map(graph.nodes.map(node => [node.id,node]))
  let node = graph.nodes.find(n => n.kind === 'trigger')
  const result = []
  while (node && node.next.length === 1 && result.length < 4) {
    let delay = 0
    node = nodes.get(node.next[0])
    if (result.length) {
      if (node?.kind !== 'delay' || !node.delayHours || node.delayHours < 24 || node.delayHours > 168) return
      delay = node.delayHours
      node = node.next.length === 1 ? nodes.get(node.next[0]) : undefined
    }
    if (node?.kind !== 'email' || !node.email) return
    result.push({delay,email:node.email})
    if (node.next.length === 1 && nodes.get(node.next[0])?.kind === 'exit') return result
  }
}
