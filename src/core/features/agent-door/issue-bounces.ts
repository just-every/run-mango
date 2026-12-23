import { bounceCategorySql, type BounceCategory } from '@/core/features/insights/mailbox-taxonomy'

// A domain with fewer readers of this issue could name one of them.
const namedFrom = 10
const shown = 20

type Row = { domain: string | null; recipients: number; delivered: number; reason: BounceCategory | null; bounced: number; hard: number }

/** Where one issue's copies bounced and what the mail services said, so a block at one host is not
 * read as a bad letter. Small domains and erased readers, whose address is gone, are counted
 * together under a null domain. */
export async function issueBounces(db: D1Database, campaignId: string, revisionId: string) {
  const { results } = await db.prepare(`WITH steps AS (
      SELECT id, transport_disposition,
        CASE WHEN instr(destination, '@')>0 THEN lower(substr(destination, instr(destination, '@') + 1)) ELSE '' END host
      FROM recipient_steps WHERE campaign_id=? AND revision_id=? AND channel='email'
    ), hosts AS (
      SELECT host, CASE WHEN host<>'' AND count(*)>=${namedFrom} THEN host END domain FROM steps GROUP BY host
    ), latest AS (
      SELECT f.recipient_step_id, f.detail_json, row_number() OVER (PARTITION BY f.recipient_step_id
        ORDER BY f.provider_occurred_at DESC, f.identity_key DESC) position
      FROM delivery_facts f JOIN steps ON steps.id=f.recipient_step_id WHERE f.kind='bounced'
    ), outcomes AS (
      SELECT hosts.domain, steps.transport_disposition disposition,
        CASE WHEN steps.transport_disposition='bounced' THEN ${bounceCategorySql("COALESCE(latest.detail_json,'{}')")} END reason,
        COALESCE(json_extract(latest.detail_json,'$.bounceType'),'')='hard' hard
      FROM steps JOIN hosts USING (host) LEFT JOIN latest ON latest.recipient_step_id=steps.id AND latest.position=1
    )
    SELECT domain, reason, sum(count(*)) OVER (PARTITION BY domain) recipients,
      sum(count(*) FILTER (WHERE disposition='delivered')) OVER (PARTITION BY domain) delivered,
      count(*) FILTER (WHERE reason IS NOT NULL) bounced, count(*) FILTER (WHERE reason IS NOT NULL AND hard) hard
    FROM outcomes GROUP BY domain, reason`).bind(campaignId, revisionId).all<Row>()
  const domains = new Map<string | null, { domain: string | null; recipients: number; delivered: number; bounced: number; hard_bounces: number; reasons: Record<string, number> }>()
  for (const row of results.filter(row => row.reason !== null)) {
    const entry = domains.get(row.domain) ?? { domain: row.domain, recipients: row.recipients, delivered: row.delivered, bounced: 0, hard_bounces: 0, reasons: {} }
    entry.bounced += row.bounced; entry.hard_bounces += row.hard
    entry.reasons[row.reason === 'other' ? 'other-or-not-recorded' : row.reason!] = row.bounced
    domains.set(row.domain, entry)
  }
  return [...domains.values()].sort((a, b) => b.bounced - a.bounced).slice(0, shown)
}
