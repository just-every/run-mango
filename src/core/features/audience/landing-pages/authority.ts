import type { Platform } from '@/core/shared/platform'
import { effectiveRole } from '../../auth/product-roles'

const samePolicy = `json_extract(s.envelope,'$.revision')=json_extract(d.row,'$.revision')
    AND json_extract(s.envelope,'$.document')=json_extract(d.evidence,'$.document')`

// Recheck the Business decision in the transaction that changes the form.
// A live page also needs the completed decision on each read and capture.
// Expiring an individual access token does not end the company delegation.
// `current` is what can lift again: a pause, a lapsed policy or a newer policy.
const decision = (current: boolean) => `JOIN agent_door_relay m ON m.decision_id=d.id
  JOIN bs_settings b ON b.singleton=1 AND b.stopped=0 AND json_extract(b.document,'$.business')=m.business
  JOIN agent_door_agents a ON a.id=d.agent AND a.revoked=0
  JOIN oa_operators n ON n.id=a.sponsor AND n.status='active' AND n.role='owner'
  LEFT JOIN operator_product_roles r ON r.operator_id=n.id
  JOIN agent_door_state s ON s.id=1${current ? ' AND s.local_paused=0' : ''}
  WHERE ((${effectiveRole}='owner' AND json_extract(d.row,'$.sponsor.id')=n.id)
    AND json_extract(d.row,'$.consent') IS NOT NULL
    AND json_extract(s.envelope,'$.business')=m.business)
    AND (json_extract(s.envelope,'$.iss')=? AND json_extract(s.envelope,'$.sub')=? AND json_extract(s.envelope,'$.aud')=?)
    ${current ? `AND (json_extract(s.envelope,'$.paused')=0 AND json_extract(s.envelope,'$.exp')>unixepoch() AND ${samePolicy})` : ''}
    AND (NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.agents') WHERE value=d.agent)
    AND NOT EXISTS(SELECT 1 FROM json_each(s.envelope,'$.revoked.consents') WHERE value=json_extract(d.row,'$.consent')))`

export const installation = (site: Platform['agentInstallation']) =>
  [site?.issuer ?? null, site?.id ?? null, site?.origin ?? null]

export const runningFormDecision = `EXISTS(SELECT 1 FROM agent_door_audit d ${decision(true)}
  AND d.id=? AND json_extract(d.row,'$.outcome')='running')`

// Staff pages have native ULIDs. A delegated page without its exact current
// revision or authority must never be mistaken for a staff publication.
const publication = (current: boolean, select = '1') => `
  SELECT ${select} FROM signup_form_revisions f JOIN agent_door_audit d ON d.id=f.decision_id
  ${decision(current)}
    AND (f.form_id=p.id AND f.published_at=p.published_at AND f.slug=p.slug
      AND f.agent_id=d.agent AND f.business=m.business AND f.sponsor_id=a.sponsor
      AND json_extract(d.row,'$.resource.kind')='signup-form-revision' AND json_extract(d.row,'$.resource.id')=f.id
      AND json_extract(d.row,'$.tool')='mango.forms.publish' AND json_extract(d.row,'$.outcome')='done')
    AND (EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value='forms:publish')
      AND json_type(d.evidence,'$.document.spend.caps') IS NULL)
    AND (json_extract(d.row,'$.decision')='autonomous'
      OR (json_extract(d.row,'$.decision')='approval' AND json_array_length(d.row,'$.approval.by')>0)
      OR (json_extract(d.row,'$.decision')='review' AND EXISTS(
        SELECT 1 FROM agent_door_reviews v WHERE v.id=json_extract(d.row,'$.review.id')
          AND json_extract(v.saved,'$.decision_id')=d.id AND v.state IN ('open','reviewed'))))
`
export const visibleLanding = `p.unpublished_at IS NULL AND (p.id NOT GLOB 'form_*' OR EXISTS (${publication(true)}))`

/** Why a published page is closed although nobody withdrew it: 'paused', 'policy_changed' or 'policy_expired'. NULL for
 * a page that is open, retired, flagged, or whose agent, permission or Business ended. Binds the installation twice. */
export const landingHeld = `CASE WHEN p.unpublished_at IS NULL AND p.id GLOB 'form_*' AND NOT (${visibleLanding}) THEN (${publication(false, `
  CASE WHEN s.local_paused<>0 OR json_extract(s.envelope,'$.paused')<>0 THEN 'paused'
    WHEN NOT (${samePolicy}) THEN 'policy_changed' ELSE 'policy_expired' END`)} LIMIT 1) END`

export type LandingCapture = { id: string; publishedAt: number; site: Platform['agentInstallation'] }

export function landingGuard(page: LandingCapture) {
  return { sql: `EXISTS(SELECT 1 FROM signup_landing_pages p WHERE p.id=? AND p.published_at=? AND ${visibleLanding})`,
    values: [page.id, page.publishedAt, ...installation(page.site)] }
}
