import type { CampaignPerformanceRow } from '../insights/campaign-performance-model'
import { savedSignupAudience } from './signup-audience.ts'

type Revision = {
  id: string
  draftAudienceId: string | null
  inclusionRuleJson: string
  exclusionRulesJson: string
  tracking: number
  has_links: number
  accepted_steps: number
  accepted_recipients: number
  erased: number
}

/** Read the approval's scope and frozen identities, never today's membership.
 * Erasure keeps anonymous transport outcomes but removes click evidence. */
export async function issueCoverage(db: D1Database, revisionIds: string[]) {
  const revisions = new Map<string, Revision>()
  if (revisionIds.length) {
    const rows = await db.prepare(`
      SELECT v.id, v.draft_audience_id draftAudienceId, v.inclusion_rule_json inclusionRuleJson,
        v.exclusion_rules_json exclusionRulesJson, v.tracking_enabled tracking,
        EXISTS (SELECT 1 FROM campaign_revision_links l WHERE l.revision_id=v.id) has_links,
        count(r.id) accepted_steps, count(DISTINCT r.contact_identity_key) accepted_recipients,
        count(*) FILTER (WHERE r.destination='') erased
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
      : !revision.accepted_recipients ? 'no_acceptance'
      : !revision.tracking ? 'tracking_off'
      : !revision.has_links ? 'no_links'
      : revision.erased ? 'erased'
      : revision.accepted_steps !== issue.recipients ? 'partial'
      : !issue.delivered && !issue.uniqueClicks ? 'no_delivery_or_click'
      : 'tracked'
    return {
      revision_id: issue.revisionId,
      signup_cohort: cohort?.signup_cohort ?? null,
      audience_id: revision?.draftAudienceId?.startsWith('signup:') ? cohort?.id ?? null : revision?.draftAudienceId ?? null,
      accepted_recipients: revision?.accepted_recipients ?? null,
      click_coverage: coverage,
      click_rate: coverage === 'tracked' ? issue.clickRate : null,
    }
  }
}
