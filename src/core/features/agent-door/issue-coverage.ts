import type { CampaignPerformanceRow } from '../insights/campaign-performance-model'
import { savedSignupAudience } from './signup-audience.ts'

type Revision = {
  id: string
  draftAudienceId: string | null
  inclusionRuleJson: string
  exclusionRulesJson: string
  tracking: number
  has_links: number
  expired_unsent: number
  accepted_steps: number
  accepted_recipients: number | null
  erased: number
  known_delivered: number
}

// Older deletions replaced every frozen key with the receipt. If another
// accepted step shares that receipt, the original overlap is unknowable.
// Two acceptances on the same step are still distinct by construction.
export const acceptedReaders = (row: 'r' | 'outcomes') => `CASE WHEN count(*) FILTER (
  WHERE ${row}.provider_accepted_at IS NOT NULL AND ${row}.destination=''
    AND ${row}.contact_identity_key=${row}.contact_id AND EXISTS (
      SELECT 1 FROM recipient_steps other
      WHERE other.contact_id=${row}.contact_id AND other.campaign_id=${row}.campaign_id
        AND other.revision_id=${row}.revision_id AND other.step_id<>${row}.step_id
        AND other.channel='email' AND other.provider_accepted_at IS NOT NULL
    )
  ) THEN NULL ELSE count(DISTINCT ${row}.contact_identity_key)
    FILTER (WHERE ${row}.provider_accepted_at IS NOT NULL) END accepted_recipients`

/** Read the approval's scope and frozen identities, never today's membership.
 * Erasure keeps anonymous transport outcomes but removes click evidence. */
export async function issueCoverage(db: D1Database, revisionIds: string[]) {
  const revisions = new Map<string, Revision>()
  if (revisionIds.length) {
    const rows = await db.prepare(`
      SELECT v.id, v.draft_audience_id draftAudienceId, v.inclusion_rule_json inclusionRuleJson,
        v.exclusion_rules_json exclusionRulesJson, v.tracking_enabled tracking,
        EXISTS (SELECT 1 FROM campaign_revision_links l WHERE l.revision_id=v.id) has_links,
        (SELECT count(*) FROM recipient_steps late WHERE late.revision_id=v.id AND late.channel='email'
          AND +late.transport_disposition='skipped' AND late.skip_reason='send-window-expired') expired_unsent,
        count(r.id) accepted_steps, ${acceptedReaders('r')},
        count(*) FILTER (WHERE r.destination='') erased,
        count(*) FILTER (WHERE r.destination<>'' AND r.transport_disposition='delivered') known_delivered
      FROM campaign_revisions v LEFT JOIN recipient_steps r ON r.revision_id=v.id
        AND r.campaign_id=v.campaign_id AND r.channel='email' AND r.provider_accepted_at IS NOT NULL
      WHERE v.id IN (SELECT value FROM json_each(?))
      GROUP BY v.id`).bind(JSON.stringify(revisionIds)).all<Revision>()
    for (const row of rows.results) revisions.set(row.id, row)
  }
  return (issue: CampaignPerformanceRow) => {
    const revision = revisions.get(issue.revisionId)
    const saved = revision?.draftAudienceId?.startsWith('signup:')
      ? savedSignupAudience(revision.draftAudienceId, revision) : null
    const cohort = saved?.signup_cohort.list === issue.topic ? saved : null
    const coverage = !revision ? 'unavailable'
      : !revision.accepted_steps ? 'no_acceptance'
      : !revision.tracking ? 'tracking_off'
      : !revision.has_links ? 'no_links'
      : revision.erased ? 'erased'
      : revision.accepted_steps !== issue.recipients ? 'partial'
      : !issue.delivered && !issue.uniqueClicks ? 'no_delivery_or_click'
      : 'tracked'
    // An erased reader's clicks are gone, not zero. The rate leaves them out of
    // both sides, and holds only if the readers still known are fully covered.
    const known = coverage === 'tracked' || (coverage === 'erased'
      && revision!.accepted_steps === issue.recipients && (revision!.known_delivered > 0 || issue.uniqueClicks > 0))
    return {
      revision_id: issue.revisionId,
      signup_cohort: cohort?.signup_cohort ?? null,
      audience_id: revision?.draftAudienceId?.startsWith('signup:') ? cohort?.id ?? null : revision?.draftAudienceId ?? null,
      accepted_recipients: revision?.accepted_recipients ?? null,
      // Without this a letter whose send-by time passed reads as completed and nothing more.
      ...(revision?.expired_unsent ? { expired_unsent: revision.expired_unsent } : {}),
      click_coverage: coverage,
      erased_recipients: issue.erased,
      click_rate: known ? issue.clickRate : null,
    }
  }
}
