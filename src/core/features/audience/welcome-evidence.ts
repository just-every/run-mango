// Only copies on this exact native email/list and manager's activation.
// Keep the original keys inside the read fence. A revision number below
// is local to one response, never a join key for another reader.
export const welcomeSnapshot = (anchor: string, source: string) => `
  WITH known AS (SELECT ${anchor} ${source}),
  copies AS (
    SELECT w.revision_id flow, w.version, w.state, w.decision_id, n.position, n.delay_hours, p.id copy,
      CASE WHEN p.transport_disposition='failed' AND p.last_error_code='outcome-unconfirmed'
        AND COALESCE(p.handed_off_at,p.provider_accepted_at,p.delivered_at) IS NULL THEN 1 ELSE 0 END outcome_unconfirmed,
      p.transport_disposition disposition, p.attempt_count attempts,
      p.scheduled_at due_at, p.next_attempt_at next_attempt_at, p.send_by_at deadline_at,
      p.first_attempt_at, p.handoff_started_at, p.handed_off_at, p.provider_accepted_at,
      p.delivered_at, p.suppressed_at, p.message_unsubscribed_at, p.bounced_at, p.complained_at, p.terminal_at,
      p.updated_at, w.started_at
    FROM known k JOIN recipient_steps p ON p.contact_id=k.contact AND p.contact_identity_key=k.contact
      AND p.destination=k.destination AND p.channel='email'
    JOIN campaign_steps s ON s.id=p.step_id AND s.revision_id=p.revision_id AND s.channel='email'
    JOIN campaign_revisions v ON v.id=p.revision_id AND v.campaign_id=p.campaign_id
      AND v.sender_name=k.sender AND v.message_category=k.topic AND k.topic='newsletter'
    JOIN welcome_nodes n ON n.revision_id=v.id
    JOIN welcome_runs w ON w.revision_id=n.flow_id
    JOIN lifecycle_audit_entries choice ON choice.id=w.delegation_id AND choice.action='welcome.delegation'
      AND choice.entity_type='setting' AND choice.entity_id='welcome'
      AND json_extract(choice.detail_json,'$.business')=k.business
    JOIN agent_door_audit activation ON activation.id=w.decision_id AND activation.agent=?8
      AND json_extract(activation.row,'$.sponsor.id')=?7 AND json_extract(activation.row,'$.consent')=?9
      AND json_extract(activation.row,'$.door')='mcp' AND json_extract(activation.row,'$.client_id')=?
      AND json_extract(activation.row,'$.tool')='mango.flows.activate'
      AND json_extract(activation.row,'$.outcome')='done'
      AND json_extract(activation.row,'$.resource.kind')='flow-revision'
      AND json_extract(activation.row,'$.resource.id')=w.revision_id
      AND EXISTS (SELECT 1 FROM json_each(activation.row,'$.scopes') WHERE value='flows:activate')
    WHERE EXISTS (SELECT 1 FROM agent_door_relay m WHERE m.decision_id=activation.id AND m.business=k.business)
    ORDER BY w.started_at DESC,w.revision_id,n.position LIMIT 101
  )
  SELECT * FROM copies ORDER BY started_at DESC,flow,position`

const clocks = ['due_at','next_attempt_at','deadline_at','first_attempt_at','handoff_started_at',
  'handed_off_at','provider_accepted_at','delivered_at','suppressed_at','message_unsubscribed_at',
  'bounced_at','complained_at','terminal_at','updated_at'] as const
export type WelcomeCopy = Record<typeof clocks[number], number | null> & {
  delay_hours: number; outcome_unconfirmed: number
  flow: string; version: number; state: string; position: number; disposition: string; attempts: number
}

// Mirror the scheduler's prior-step clock only while the child is waiting.
// Never present this estimate as a stored schedule or replace a recorded due.
function projectedDue(row: WelcomeCopy, prior?: WelcomeCopy) {
  if (row.state !== 'live' || row.disposition !== 'queued' || row.due_at !== null
    || prior?.flow !== row.flow || prior.position !== row.position - 1
    || !['accepted', 'delivered'].includes(prior.disposition)) return null
  const occurrence = prior.handed_off_at ?? prior.provider_accepted_at ?? prior.delivered_at
  return occurrence === null ? null : new Date(occurrence + row.delay_hours * 3_600_000).toISOString()
}

export function welcomeProjection(rows: WelcomeCopy[], now: number) {
  const revisions = new Set<string>()
  const copies = rows.slice(0, 100).map((row, index) => {
    revisions.add(row.flow)
    const times = Object.fromEntries(clocks.map(key => {
      // Waiting children carry the hard end as a scheduling sentinel.
      const value = key === 'next_attempt_at' && (row.due_at === null || row.disposition !== 'queued')
        ? null : row[key]
      return [key, value === null ? null : new Date(value).toISOString()]
    }))
    return { id: index + 1, revision_in_snapshot: revisions.size, version: row.version, run_state: row.state,
      projected_due_at: projectedDue(row, rows[index - 1]), outcome_unconfirmed: !!row.outcome_unconfirmed,
      step: row.position, disposition: row.disposition, attempts: row.attempts, ...times }
  })
  return { as_of: new Date(now).toISOString(), channel: 'email', history: copies.length ? 'observed' : 'unknown',
    copies, truncated: rows.length > 100 }
}
