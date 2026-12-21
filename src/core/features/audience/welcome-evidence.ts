// Only copies on this exact native email/list and manager's activation.
// Keep the original keys inside the read fence. A revision number below
// is local to one response, never a join key for another reader.
export const welcomeSnapshot = (anchor: string, source: string) => `
  WITH known AS (SELECT ${anchor} ${source} AND a.email=?2),
  copies AS (
    SELECT w.revision_id flow, w.version, w.state, w.decision_id, n.position, p.id copy,
      p.transport_disposition disposition, p.attempt_count attempts,
      p.scheduled_at due_at, p.next_attempt_at next_attempt_at, p.send_by_at deadline_at,
      p.first_attempt_at, p.handoff_started_at, p.handed_off_at, p.provider_accepted_at,
      p.delivered_at, p.suppressed_at, p.message_unsubscribed_at, p.bounced_at, p.terminal_at,
      p.updated_at, w.started_at
    FROM known k JOIN recipient_steps p ON p.contact_id=k.contact AND p.contact_identity_key=k.contact
      AND p.destination=k.destination AND p.channel='email'
    JOIN campaign_steps s ON s.id=p.step_id AND s.revision_id=p.revision_id AND s.channel='email'
    JOIN campaign_revisions v ON v.id=p.revision_id AND v.campaign_id=p.campaign_id
      AND v.sender_name=k.sender AND v.message_category=k.topic AND k.topic='newsletter'
    JOIN welcome_nodes n ON n.revision_id=v.id
    JOIN welcome_runs w ON w.revision_id=n.flow_id
    JOIN lifecycle_audit_entries choice ON choice.id=w.delegation_id AND choice.action='welcome.delegation'
      AND json_extract(choice.detail_json,'$.business')=k.business
    JOIN agent_door_audit activation ON activation.id=w.decision_id AND activation.agent=?8
      AND json_extract(activation.row,'$.sponsor.id')=?7 AND json_extract(activation.row,'$.consent')=?9
      AND json_extract(activation.row,'$.tool')='mango.flows.activate'
      AND json_extract(activation.row,'$.outcome')='done'
      AND json_extract(activation.row,'$.resource.id')=w.revision_id
    WHERE EXISTS (SELECT 1 FROM agent_door_relay m WHERE m.decision_id=activation.id AND m.business=k.business)
    ORDER BY w.started_at DESC,w.revision_id,n.position LIMIT 101
  )
  SELECT * FROM copies ORDER BY started_at DESC,flow,position`

const clocks = ['due_at','next_attempt_at','deadline_at','first_attempt_at','handoff_started_at',
  'handed_off_at','provider_accepted_at','delivered_at','suppressed_at','message_unsubscribed_at',
  'bounced_at','terminal_at','updated_at'] as const
export type WelcomeCopy = Record<typeof clocks[number], number | null> & {
  flow: string; version: number; state: string; position: number; disposition: string; attempts: number
}

export function welcomeProjection(rows: WelcomeCopy[], now: number) {
  const revisions = new Set<string>()
  const copies = rows.slice(0,100).map(row => {
    revisions.add(row.flow)
    const times = Object.fromEntries(clocks.map(key => {
      // Waiting children carry the hard end as a scheduling sentinel.
      const value = key === 'next_attempt_at' && (row.due_at === null || row.disposition !== 'queued')
        ? null : row[key]
      return [key, value === null ? null : new Date(value).toISOString()]
    }))
    return { revision_in_snapshot: revisions.size, version: row.version, run_state: row.state,
      step: row.position, disposition: row.disposition, attempts: row.attempts, ...times }
  })
  return { as_of: new Date(now).toISOString(), channel: 'email', copies, truncated: rows.length > 100 }
}
