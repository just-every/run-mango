import { cutoffSql, windowMs } from './welcome-window'

// A positive, first-ever newsletter confirmation from the native form is
// the trigger. Re-read the evidence, including after missed Cron slots. No
// signup payload, import timestamp or externally supplied event can enroll.
// A native merge moves the proof, but queued rows retain their identities.
// Compare destinations within the original first step as well. The bounded,
// uncorrelated set avoids scanning the series once per potential entrant.
export function confirmations(guard: string, page: number, enrolling = false) {
  // A held confirmation keeps its original window. Filter before LIMIT so
  // stale evidence cannot consume capacity or starve the next page.
  const entries = `SELECT e.contact_id, e.destination, e.confirmed_at
  FROM consent_evidence e CROSS JOIN clock
  JOIN consent_confirmations proof ON proof.consent_evidence_id=e.id AND proof.contact_id=e.contact_id
    AND proof.channel='email' AND proof.confirmed_at=e.confirmed_at
  JOIN contact_email_addresses address ON address.contact_id=e.contact_id AND address.email=e.destination
  JOIN contacts ct ON ct.id=e.contact_id AND ct.merge_lock IS NULL
  JOIN first_node f ON f.sender_name=e.brand_or_legal_sender
  WHERE e.channel='email' AND e.message_category='newsletter' AND e.confirmation_required=1
    AND e.confirmed_at>f.started_at AND e.confirmed_at<f.cutoff_at AND e.confirmed_at<=clock.checked_at
    ${enrolling ? `AND clock.checked_at<f.cutoff_at AND e.confirmed_at+${windowMs}>clock.checked_at` : ''}
    AND (EXISTS(SELECT 1 FROM signup_form_captures capture
        WHERE capture.evidence_id=e.id AND capture.confirmed_at=e.confirmed_at
          AND capture.confirmation_required=1 AND capture.resubscribe=0)
      OR (e.capture_method='landing-page' AND EXISTS(
        SELECT 1 FROM signup_landing_captures l JOIN signup_form_revisions page ON page.form_id=l.page_id
        WHERE l.consent_id=e.id AND page.published_at<=e.occurred_at AND page.decision_id IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM contact_history WHERE id=e.id||'_resubscribe')))
    AND e.occurred_at>f.started_at AND e.confirmed_at>=e.occurred_at
    AND NOT EXISTS(SELECT 1 FROM consent_evidence old WHERE old.channel='email'
      AND old.message_category=e.message_category AND old.destination=e.destination
      AND (old.confirmed_at<e.confirmed_at OR (old.confirmed_at=e.confirmed_at AND old.id<e.id)))
    AND NOT EXISTS(SELECT 1 FROM recipient_steps r WHERE r.revision_id=f.id
      AND r.step_id=f.step_id AND r.contact_identity_key=e.contact_id)
    AND e.destination NOT IN (SELECT r.destination FROM first_node first
      JOIN recipient_steps r ON r.revision_id=first.id AND r.step_id=first.step_id
      WHERE r.destination IS NOT NULL)
  ORDER BY e.confirmed_at,e.id
  LIMIT COALESCE((SELECT max(0,min(${page},max_contacts-(SELECT count(*) FROM recipient_steps WHERE revision_id=f.id))) FROM first_node f),0)`

  return `WITH first_node AS (
      SELECT w.*,v.id,v.sender_name,s.id step_id,${cutoffSql} cutoff_at FROM welcome_runs w
      JOIN welcome_nodes n ON n.flow_id=w.revision_id AND n.position=1
      JOIN campaign_revisions v ON v.id=n.revision_id
      JOIN campaign_steps s ON s.revision_id=v.id
      WHERE w.state<>'retired' AND ${guard}
    ), clock AS (SELECT max(?,unixepoch('subsec')*1000) checked_at), entries AS (${entries})`
}
