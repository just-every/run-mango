import { IntegrationError } from './schema';

type Clicker = {contactId: string; email: string; displayName: string; emailStatus: string; clicks: number; firstClickedAt: number; lastClickedAt: number; links: string};
const iso = (at: number) => new Date(at).toISOString();

/** Name the readers behind an issue's counted clicks, across its sent revisions.
 * Automated requests never count. A click is interest to weigh, never permission to write. */
export async function readIssueClicks(db: D1Database, campaignId: string, page: {cursor: string; limit: number}) {
  const now = Date.now();
  const [issue, evidence, clickers] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT c.id, v.email_subject subject FROM campaigns c LEFT JOIN campaign_revisions v ON v.id=c.active_revision_id WHERE c.id=?`).bind(campaignId),
    db.prepare(`SELECT count(*) sent, count(*) FILTER (WHERE v.tracking_enabled=1) tracked,
        (SELECT count(*) FROM link_click_facts f JOIN recipient_steps s ON s.id=f.recipient_step_id LEFT JOIN contacts c ON c.id=s.contact_id
          WHERE s.campaign_id=?1 AND s.channel='email' AND f.automated=0 AND c.id IS NULL) unnamed
      FROM recipient_steps r JOIN campaign_revisions v ON v.id=r.revision_id
      WHERE r.campaign_id=?1 AND r.channel='email' AND r.handoff_started_at IS NOT NULL`).bind(campaignId),
    db.prepare(`WITH links AS (
        SELECT r.contact_id, f.destination_url, count(*) clicks, min(f.occurred_at) first_at, max(f.occurred_at) last_at
        FROM link_click_facts f JOIN recipient_steps r ON r.id=f.recipient_step_id
        WHERE r.campaign_id=? AND r.channel='email' AND f.automated=0 GROUP BY r.contact_id, f.destination_url
      )
      SELECT c.id contactId, c.email, c.display_name displayName, c.email_status emailStatus,
        sum(l.clicks) clicks, min(l.first_at) firstClickedAt, max(l.last_at) lastClickedAt,
        json_group_array(json_object('destinationUrl',l.destination_url,'clicks',l.clicks)) links
      FROM links l JOIN contacts c ON c.id=l.contact_id WHERE c.id>? GROUP BY c.id ORDER BY c.id LIMIT ?`).bind(campaignId, page.cursor, page.limit),
  ]);
  const found = issue.results[0];
  if (!found) throw new IntegrationError('campaign_not_found', 404);
  const {sent, tracked, unnamed} = evidence.results[0] as {sent: number; tracked: number; unnamed: number};
  const coverage = !sent ? 'not_sent' : !tracked ? 'tracking_off' : tracked < sent ? 'partial' : 'tracked';
  // Without click tracking nobody was observed, which is not the same as nobody clicking.
  const observed = coverage === 'tracked' || coverage === 'partial';
  const rows = clickers.results as unknown as Clicker[];
  return {
    campaignId, subject: found.subject ?? null, asOf: iso(now), coverage,
    clickers: observed ? rows.map(row => ({...row, firstClickedAt: iso(row.firstClickedAt), lastClickedAt: iso(row.lastClickedAt), links: JSON.parse(row.links)})) : null,
    unnamedClicks: observed ? unnamed : null,
    nextCursor: rows.length === page.limit ? rows.at(-1)!.contactId : null,
  };
}
