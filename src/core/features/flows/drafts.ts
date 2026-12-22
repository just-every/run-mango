import type { NativeBatch } from '../agent-door/native-batch'
import { htmlToText } from '../campaigns/authoring-content'
import { activityStatement } from '../auth/activity-record'
import { graphSchema, validateGraph } from './graph'
import { flowStarters } from './starters'
import { digestJson } from '../lifecycle/digest'
import { keyOf, type CustomerRules } from './customer-triggers'

export type WelcomeMessage = { subject: string; preheader: string; html: string; delay_hours: number }

export function welcomeGraph(name: string, messages?: WelcomeMessage[]) {
  const starter = flowStarters[0].graph
  if (!messages) return { ...starter, name }
  const path = messages.flatMap(({subject, preheader, html, delay_hours}, index) => [
    ...(index ? [{ id: 'wait-' + index, kind: 'delay', label: 'Wait', delayHours: delay_hours }] : []),
    { id: 'email-' + index, kind: 'email', label: 'Welcome ' + (index + 1), email: {subject, preheader, html, text: htmlToText(html)} },
  ])
  const nodes = [starter.nodes[0], ...path, starter.nodes.at(-1)!]
  return { name, trigger: starter.trigger,
    nodes: nodes.map((node, i) => ({ ...node, next: nodes[i+1] ? [nodes[i+1].id] : [] })) }
}

/** The same linear path, begun by a customer's event or date. The first message may wait too. */
export function customerGraph(name: string, customer: CustomerRules, messages: WelcomeMessage[]) {
  const trigger = keyOf(customer.trigger)
  const path = messages.flatMap(({subject, preheader, html, delay_hours}, index) => [
    ...(delay_hours ? [{ id: 'wait-' + index, kind: 'delay', label: 'Wait', delayHours: delay_hours }] : []),
    { id: 'email-' + index, kind: 'email', label: 'Message ' + (index + 1), email: {subject, preheader, html, text: htmlToText(html)} },
  ])
  const nodes = [{ id: 'trigger', kind: 'trigger', label: trigger }, ...path, { id: 'exit', kind: 'exit', label: 'End flow' }]
  return { name, trigger: 'Customer: ' + trigger, customer,
    nodes: nodes.map((node, i) => ({ ...node, next: nodes[i+1] ? [nodes[i+1].id] : [] })) }
}

export async function readDraft(db: D1Database, id: string) {
  const row = await db.prepare('SELECT graph_json,created_at FROM flow_draft_revisions WHERE id=?')
    .bind(id).first<{ graph_json: string; created_at: number }>()
  return row && { ...row, stamp: await digestJson([id, row.graph_json]) }
}

// Both the visual editor and the delegated writer save through this boundary.
// Editing appends a revision. The receipt for the preceding save cannot be
// superseded twice or used to authorize a changed graph.
export async function saveFlowDraft(db: D1Database, value: unknown, actor: {
  id: string; batch?: NativeBatch; agentOperation?: string; previous?: { id: string; stamp: string }
}) {
  const input = graphSchema.safeParse(value)
  if (!input.success) return { error: 'invalid_flow_graph' as const }
  const errors = validateGraph(input.data)
  if (errors.length) return { error: 'flow_validation' as const, errors }
  const prior = actor.previous
  const original = prior && await readDraft(db, prior.id)
  if (prior && original?.stamp !== prior.stamp) return { error: 'revision_changed' as const }
  const id = crypto.randomUUID(), now = Date.now(), json = JSON.stringify(input.data)
  const writes = [db.prepare('INSERT INTO flow_draft_revisions(id,name,graph_json,created_by,created_at) VALUES(?,?,?,?,?)')
    .bind(id, input.data.name, json, actor.id, now)]
  if (prior && original) writes.push(db.prepare(`INSERT INTO welcome_edits(previous_id,replacement_id)
    VALUES((SELECT id FROM flow_draft_revisions WHERE id=? AND graph_json=?),?)`).bind(prior.id, original.graph_json, id))
  writes.push(activityStatement(db, { key: actor.agentOperation ? 'flow-draft:' + actor.agentOperation : id,
    action: 'flow-draft-saved', entityType: 'flow', entityId: id, actorId: actor.id,
    actorType: actor.agentOperation ? 'agent' : 'operator', detail: { state: 'draft', previous: prior?.id }, at: now }))
  try { await (actor.batch ? actor.batch(writes) : db.batch(writes)) } catch (error) {
    if (prior && /welcome_edits/.test(String(error))) return { error: 'revision_changed' as const }
    throw error
  }
  return { id, revisionId: id, state: 'draft' as const, stamp: await digestJson([id, json]) }
}
