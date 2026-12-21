import { withoutRelayRequest } from './relay-evidence'
import { signupSources, type SignupCohort } from './signup-cohort'

// Keep the evidence link until after ranking. A second signup cannot supply a
// missing source, and simultaneous first confirmations must agree on attribution.
export const rankedConfirmations = (member = false) => `ranked AS (
      SELECT e.message_category list, e.destination, e.contact_id, e.brand_or_legal_sender sender, e.confirmed_at,
        min(${withoutRelayRequest()}) OVER (PARTITION BY e.message_category,e.destination,e.confirmed_at) supported,
        rank() OVER (PARTITION BY e.message_category,e.destination ORDER BY e.confirmed_at) position,
        CASE WHEN c.id IS NOT NULL THEN 'confirmation_link'
             WHEN e.capture_method='csv-import' THEN 'imported_confirmation_time' ELSE 'unknown' END confirmed_by,
        CASE WHEN c.id IS NOT NULL AND s.source IN (${signupSources.map(source => `'${source}'`).join(',')})
             THEN s.source ELSE 'unknown' END source
      FROM consent_evidence e
      LEFT JOIN consent_confirmations c ON c.consent_evidence_id=e.id AND c.contact_id=e.contact_id
        AND c.channel='email' AND c.confirmed_at IS NOT NULL
      LEFT JOIN signup_form_captures s ON s.evidence_id=e.id AND s.confirmation_required=1 AND s.confirmed_at=e.confirmed_at
      WHERE e.channel='email' AND e.confirmation_required=1 AND e.confirmed_at>=? AND e.confirmed_at<?
        AND ${member ? 'e.message_category=? AND e.contact_id=? AND e.destination=?' : '(? IS NULL OR e.message_category=?)'}
    ), confirmations AS (SELECT * FROM ranked WHERE supported)`

export const firstOrigin = `CASE WHEN min(e.source)=max(e.source) THEN min(e.source) ELSE 'unknown' END source,
        CASE WHEN min(e.confirmed_by)=max(e.confirmed_by) THEN min(e.confirmed_by) ELSE 'unknown' END confirmed_by`

/** Match only the address selected by normal channel eligibility on this contact. */
export async function matchesSignupCohort(db: D1Database, scope: SignupCohort, contactId: string, destination: string) {
  const row = await db.prepare(`WITH ${rankedConfirmations(true)}
    SELECT ${firstOrigin} FROM confirmations e WHERE e.position=1 GROUP BY e.list,e.destination`)
    .bind(Date.parse(scope.from), Date.parse(scope.to), scope.list, contactId, destination)
    .first<{ source: string; confirmed_by: string }>()
  return row?.source === scope.source && row.confirmed_by === scope.confirmed_by
}
