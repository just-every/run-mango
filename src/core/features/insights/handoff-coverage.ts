import { flowMessage } from '../lifecycle/flow-revisions'

// An explicit unknown is a recorded result. A reservation, local deferral
// or delivery event is not a provider response to another attempt.
export const emailHandoffOutcome = `operation='provider-handoff' AND model_or_channel='email'
  AND outcome IN ('accepted','rejected','unknown','failed')`

export type HandoffCoverage = {
  revision_id: string; step_id: string; intact: number | null; attempts: number; outcome_gaps: number
}

// Compare each retained counter separately so retries cannot cover a missing
// result on another copy. Check each email step against the approval snapshot.
export function handoffCoverage(db: D1Database, revisionIds: string[]) {
  return db.prepare(`
    WITH revisions AS (
      SELECT v.id, v.campaign_id, v.approved_at
      FROM campaign_revisions v WHERE v.id IN (SELECT value FROM json_each(?))
        AND NOT ${flowMessage('v.id')}
    ), facts AS (
      SELECT campaign_id, recipient_step_id, count(*) outcomes
      FROM external_cost_facts
      WHERE campaign_id IN (SELECT campaign_id FROM revisions) AND ${emailHandoffOutcome}
      GROUP BY campaign_id, recipient_step_id
    )
    SELECT v.id revision_id, s.id step_id, coalesce(sum(r.attempt_count),0) attempts,
      count(*) FILTER (WHERE r.attempt_count<>coalesce(p.outcomes,0)) outcome_gaps,
      ac.eligible_contact_count=count(r.id) AND ac.recipient_step_count=ac.eligible_contact_count*
        (SELECT count(*) FROM campaign_steps WHERE revision_id=v.id AND channel='email') intact
    FROM revisions v JOIN campaign_steps s ON s.revision_id=v.id AND s.channel='email'
    LEFT JOIN campaign_approval_requests a ON a.campaign_id=v.campaign_id AND a.revision_id=v.id AND a.approved_at=v.approved_at
    LEFT JOIN campaign_audiences f ON f.revision_id=v.id AND f.as_of_at=a.approved_at
    LEFT JOIN campaign_audience_channel_counts ac ON ac.audience_id=f.id AND ac.channel='email'
    LEFT JOIN recipient_steps r ON r.campaign_id=v.campaign_id AND r.revision_id=v.id AND r.step_id=s.id AND r.channel=s.channel
    LEFT JOIN facts p ON p.campaign_id=r.campaign_id AND p.recipient_step_id=r.id
    GROUP BY v.id, s.id`).bind(JSON.stringify(revisionIds))
}
