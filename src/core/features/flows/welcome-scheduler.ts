import { confirmations } from './welcome-confirmations'
import type { Platform } from '@/core/shared/platform'
import { closeWelcome } from './welcome-control'
import { liveWelcome, validNodes, welcomeValues } from './welcome-authority'
import { windowMs } from './welcome-window'

// Persist the entire path once. A null scheduled_at and next_attempt_at at
// the hard end keep a child inert until the previous provider outcome is
// positive. The recipient and campaign deadlines still apply independently.
function enroll(db: D1Database, authority: (string|null)[], at: number) {
  return db.prepare(`${confirmations(`w.state='live' AND ${validNodes} AND ${liveWelcome}`,100,true)}
    INSERT INTO recipient_steps(id,campaign_id,revision_id,step_id,contact_id,contact_identity_key,channel,
      destination,idempotency_key,transport_disposition,attempt_count,next_attempt_at,reconcile_until,
      send_by_at,scheduled_at,created_at,updated_at)
    SELECT lower(hex(randomblob(16))),v.campaign_id,v.id,s.id,e.contact_id,e.contact_id,'email',e.destination,
      v.campaign_id||':'||v.id||':'||s.id||':'||e.contact_id,'queued',0,
      CASE WHEN n.position=1 THEN e.confirmed_at ELSE f.ends_at END,
      f.ends_at+n.reconciliation_ms,
      CASE WHEN n.position=1 THEN min(f.ends_at,e.confirmed_at+${windowMs}) ELSE f.ends_at END,
      CASE WHEN n.position=1 THEN e.confirmed_at END,?,?
    FROM entries e CROSS JOIN first_node f JOIN welcome_nodes n ON n.flow_id=f.revision_id
    JOIN campaign_revisions v ON v.id=n.revision_id JOIN campaign_steps s ON s.revision_id=v.id
    WHERE e.confirmed_at < f.cutoff_at
    ON CONFLICT(revision_id,step_id,contact_identity_key) DO NOTHING`)
    .bind(...authority,at,at,at)
}

export async function scheduleWelcome(platform: Platform, at: number) {
  const db = platform.database.$client
  const run = await db.prepare("SELECT ends_at FROM welcome_runs WHERE state<>'retired'").first<{ends_at:number}>()
  if (!run) return
  if (run.ends_at <= at) {
    await db.batch(closeWelcome(db,'retired','scheduler','system',at,'w.ends_at<=?',[at]))
    return
  }
  await db.batch([
    enroll(db,await welcomeValues(platform),at),
    db.prepare(`INSERT INTO campaign_revision_candidates(id,revision_id,contact_id,contact_identity_key,matched_at,created_at)
      SELECT lower(hex(randomblob(16))),r.revision_id,r.contact_id,r.contact_identity_key,first_step.scheduled_at,?
      FROM recipient_steps r JOIN welcome_nodes n ON n.revision_id=r.revision_id
      JOIN welcome_nodes first_node ON first_node.flow_id=n.flow_id AND first_node.position=1
      JOIN campaign_steps s ON s.revision_id=first_node.revision_id
      JOIN recipient_steps first_step ON first_step.revision_id=s.revision_id AND first_step.step_id=s.id
        AND first_step.contact_identity_key=r.contact_identity_key
      WHERE r.created_at=? AND r.transport_disposition='queued'
      ON CONFLICT(revision_id,contact_identity_key) DO NOTHING`).bind(at,at),
    db.prepare(`WITH prior AS (
      SELECT n.revision_id child,s.id child_step,r.contact_identity_key identity_key,r.transport_disposition outcome,
        COALESCE(r.handed_off_at,r.provider_accepted_at,r.delivered_at)+n.delay_hours*3600000 due,
        n.reconciliation_ms reconciliation
      FROM welcome_nodes n JOIN welcome_runs w ON w.revision_id=n.flow_id
      JOIN campaign_steps s ON s.revision_id=n.revision_id
      JOIN welcome_nodes previous ON previous.flow_id=n.flow_id AND previous.position=n.position-1
      JOIN recipient_steps r ON r.revision_id=previous.revision_id
      WHERE w.state='live' AND r.transport_disposition IN ('accepted','delivered','bounced','failed','skipped')
    )
    UPDATE recipient_steps AS child SET
      scheduled_at=p.due,next_attempt_at=p.due,
      send_by_at=min(child.send_by_at,COALESCE(p.due+${windowMs},child.send_by_at)),
      reconcile_until=min(child.reconcile_until,COALESCE(p.due+${windowMs}+p.reconciliation,child.reconcile_until)),
      transport_disposition=CASE WHEN p.outcome IN ('accepted','delivered') AND p.due<child.send_by_at
        THEN 'queued' ELSE 'skipped' END,
      skip_reason=CASE WHEN p.outcome NOT IN ('accepted','delivered') THEN 'earlier-step-exited'
        WHEN p.due>=child.send_by_at THEN 'send-window-expired' END,
      terminal_at=CASE WHEN p.outcome NOT IN ('accepted','delivered') OR p.due>=child.send_by_at THEN ? END,updated_at=?
    FROM prior p WHERE child.revision_id=p.child AND child.step_id=p.child_step AND child.contact_identity_key=p.identity_key
      AND child.transport_disposition='queued' AND child.scheduled_at IS NULL
      AND (p.due IS NOT NULL OR p.outcome NOT IN ('accepted','delivered'))`).bind(at,at),
  ])
}
