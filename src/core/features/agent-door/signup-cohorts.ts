import { optInWindow } from './confirmed-opt-ins.ts'

const iso = (at: number) => new Date(at).toISOString()
const definition = 'Count each email address once per list at its first required confirmation in the UTC window [from,to). '
  + 'Source comes only from the linked signup form capture. Missing or conflicting origins stay unknown. '
  + 'Only list identifiers using letters, digits, underscores or hyphens are shown. Other categories are grouped under null. '
  + 'Engaged means at least one later non-automated email click through as_of for that address, sender and list. '
  + 'Automated-only readers had no human click. Current email or topic opt-outs overlap historical counts. These counts grant no sending permission.'

// Keep the evidence link until after ranking. A second signup cannot supply a
// missing source, and simultaneous first confirmations must agree on attribution.
export async function signupCohorts(db: D1Database, args: Record<string, unknown>, now: number) {
  const { from, to } = optInWindow({ ...args, to: args.to ?? iso(now) }, now)
  const list = typeof args.list === 'string' ? args.list : null
  const base = { window: { from: iso(from), to: iso(to) }, as_of: iso(now), definition }
  const [coverage, counts] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT covered_from, ? IS NULL OR ?='newsletter' OR EXISTS (
        SELECT 1 FROM consent_evidence WHERE channel='email' AND message_category=?
      ) known FROM list_growth_baseline WHERE channel='email'`).bind(list, list, list),
    db.prepare(`WITH confirmations AS (
      SELECT e.message_category list, e.destination, e.contact_id, e.brand_or_legal_sender sender, e.confirmed_at,
        rank() OVER (PARTITION BY e.message_category,e.destination ORDER BY e.confirmed_at) position,
        CASE WHEN c.id IS NOT NULL THEN 'confirmation_link'
             WHEN e.capture_method='csv-import' THEN 'imported_confirmation_time' ELSE 'unknown' END confirmed_by,
        CASE WHEN c.id IS NOT NULL AND s.source IN ('Email','Social','Search','Referral','Paid','Embed','Direct','Mango')
             THEN s.source ELSE 'unknown' END source
      FROM consent_evidence e
      LEFT JOIN consent_confirmations c ON c.consent_evidence_id=e.id AND c.contact_id=e.contact_id
        AND c.channel='email' AND c.confirmed_at IS NOT NULL
      LEFT JOIN signup_form_captures s ON s.evidence_id=e.id AND s.confirmation_required=1 AND s.confirmed_at=e.confirmed_at
      WHERE e.channel='email' AND e.confirmation_required=1 AND e.confirmed_at>=? AND e.confirmed_at<?
        AND (? IS NULL OR e.message_category=?)
    ), readers AS (
      SELECT e.list, e.destination,
        CASE WHEN min(e.source)=max(e.source) THEN min(e.source) ELSE 'unknown' END source,
        CASE WHEN min(e.confirmed_by)=max(e.confirmed_by) THEN min(e.confirmed_by) ELSE 'unknown' END confirmed_by,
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
  return { ...base, status: from < start || to > now ? 'partial' : 'complete',
    coverage: { from: iso(start), through: iso(Math.min(to, now)) }, rows: counts.results }
}
