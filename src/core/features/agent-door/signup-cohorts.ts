import { signupAudienceId } from './signup-audience.ts'
import { signupCohortSchema } from '../audience/signup-cohort'
import { firstOrigin, rankedConfirmations } from '../audience/signup-confirmations'
import { optInWindow } from './confirmed-opt-ins.ts'

const iso = (at: number) => new Date(at).toISOString()
const definition = 'Count each email address once per list at its first required confirmation in the UTC window [from,to). '
  + 'Source comes only from the linked signup form capture. Missing or conflicting origins stay unknown. '
  + 'Only list identifiers using letters, digits, underscores or hyphens are shown. Other categories are grouped under null. '
  + 'Engaged means at least one later non-automated email click through as_of for that address, sender and list. '
  + 'Automated-only readers had no human click. Current email or topic opt-outs overlap historical counts. These counts grant no sending permission.'

export async function signupCohorts(db: D1Database, args: Record<string, unknown>, now: number) {
  const { from, to } = optInWindow({ ...args, to: args.to ?? iso(now) }, now)
  const list = typeof args.list === 'string' ? args.list : null
  const base = { window: { from: iso(from), to: iso(to) }, as_of: iso(now), definition }
  const [coverage, counts] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT covered_from, ? IS NULL OR ?='newsletter' OR EXISTS (
        SELECT 1 FROM consent_evidence WHERE channel='email' AND message_category=?
      ) known FROM list_growth_baseline WHERE channel='email'`).bind(list, list, list),
    db.prepare(`WITH ${rankedConfirmations()}, readers AS (
      SELECT e.list, e.destination,
        ${firstOrigin},
        max(f.automated IS 0) engaged, max(f.automated IS 1) automated,
        max(a.channel_status IS 'unsubscribed' OR t.contact_id IS NOT NULL) opted_out
      FROM confirmations e
      LEFT JOIN contact_email_addresses a ON a.contact_id=e.contact_id AND a.email=e.destination
      LEFT JOIN subscriber_topic_opt_outs t ON t.contact_id=e.contact_id AND t.topic=e.list AND t.sender=e.sender
      LEFT JOIN recipient_steps r ON r.contact_id=e.contact_id AND r.channel='email' AND r.destination=e.destination
      LEFT JOIN campaign_revisions v ON v.id=r.revision_id AND v.campaign_id=r.campaign_id
        AND v.message_category=e.list AND v.sender_name=e.sender
      LEFT JOIN link_click_facts f ON v.id IS NOT NULL AND f.recipient_step_id=r.id
        AND f.occurred_at>e.confirmed_at AND f.occurred_at<=?
      WHERE e.position=1
      GROUP BY e.list,e.destination
    )
    SELECT CASE WHEN length(list) BETWEEN 1 AND 160 AND list NOT GLOB '*[^A-Za-z0-9_-]*' THEN list END list,
      source, confirmed_by, count(*) confirmed, sum(engaged) engaged,
      sum(automated AND NOT engaged) automated_only,sum(opted_out) opted_out
    FROM readers GROUP BY 1,source,confirmed_by ORDER BY 1,source,confirmed_by`)
      .bind(from, Math.min(to, now), list, list, now),
  ])
  const baseline = coverage.results[0]
  if (!baseline) return { ...base, status: 'read_failure', reason: 'Email list coverage is unavailable.' }
  if (!baseline.known) return { ...base, status: 'no_source', reason: 'No email consent evidence for this list.' }
  const start = Number(baseline.covered_from)
  const through = iso(Math.min(to, now))
  const rows = counts.results.map(row => {
    const scope = signupCohortSchema.safeParse({ ...base.window, to: through, list: row.list, source: row.source, confirmed_by: row.confirmed_by })
    return { ...row, audience_id: scope.success ? signupAudienceId(scope.data) : null }
  })
  return { ...base, status: from < start || to > now ? 'partial' : 'complete',
    coverage: { from: iso(start), through }, rows }
}
