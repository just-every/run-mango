import { settleCancelledRecipients } from '../lifecycle/recipient-repository'

// Keep provider receipts and uncertain work. A pause invalidates outstanding
// leases, while retirement additionally settles every unsent step.
type Close = [db: D1Database, state: 'paused' | 'retired', actor: string,
  type: 'agent' | 'operator' | 'system', at: number, guard: string, values: unknown[]]
export const closeWelcome = (...args: Close) => closeFlow('welcome', ...args)
export const closeCustomerFlow = (...args: Close) => closeFlow('customer_flow', ...args)
function closeFlow(flow: 'welcome' | 'customer_flow', ...[db, state, actor, type, at, guard, values]: Close) {
  const event = crypto.randomUUID()
  const affected = 'SELECT entity_id FROM lifecycle_audit_entries WHERE id=?'
  const nodes = `SELECT revision_id FROM ${flow}_nodes WHERE flow_id=(${affected})`
  return [
    db.prepare(`INSERT INTO lifecycle_audit_entries
      (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'flow',w.revision_id,?,?,?,json_object('version',w.version+1,'activation',w.decision_id),?,?
      FROM ${flow}_runs w WHERE w.state NOT IN ('retired',?) AND (${guard})`)
      .bind(event,event,(flow === 'welcome' ? 'welcome.' : 'customer-flow.')+state,type,actor,at,at,state,...values),
    db.prepare(`UPDATE ${flow}_runs SET state=?,version=version+1 WHERE revision_id=(${affected})`).bind(state,event),
    ...(state === 'retired' ? [
      db.prepare(`UPDATE campaigns SET state='cancelled',cancelled_at=?,updated_at=?
        WHERE active_revision_id IN (${nodes}) AND state IN ('scheduled','dispatching','paused')`).bind(at,at,event),
      db.prepare(`${settleCancelledRecipients} AND revision_id IN (${nodes})`).bind(at,at,event),
    ] : [
      db.prepare(`UPDATE recipient_steps SET lease_token=NULL,lease_expires_at=NULL,updated_at=?
        WHERE transport_disposition='queued' AND revision_id IN (${nodes})`).bind(at,event),
    ]),
  ]
}
