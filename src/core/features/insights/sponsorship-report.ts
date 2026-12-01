import type { Database } from '@/core/platform/db/client';
import { sponsorLink } from '@/core/features/campaigns/sponsorships';
import { assertCampaignReportReadable } from './campaign-recipient-query';

type BookedIssue = { id: string; issueName: string; sponsorName: string };
const bookedIssues = `SELECT s.id, COALESCE(active.name, original.name) AS issueName, s.sponsor_name AS sponsorName
  FROM newsletter_sponsorships s
  JOIN campaigns c ON c.id = s.campaign_id
  JOIN campaign_revisions original ON original.id = s.revision_id
  LEFT JOIN campaign_revisions active ON active.id = c.active_revision_id`;

export async function listSponsoredIssues(database: Database) {
  await assertCampaignReportReadable(database);
  return (await database.$client.prepare(`${bookedIssues} ORDER BY s.booked_at DESC, s.id DESC`).all<BookedIssue>()).results;
}

export async function sponsorshipReport(database: Database, id: string) {
  await assertCampaignReportReadable(database);
  const db = database.$client;
  const issue = await db.prepare(`SELECT issues.*, s.campaign_id AS campaignId
    FROM (${bookedIssues} WHERE s.id = ?) issues JOIN newsletter_sponsorships s ON s.id = issues.id`)
    .bind(id).first<BookedIssue & { campaignId: string }>();
  if (!issue) return null;
  const { campaignId, ...details } = issue;
  // Schedule changes may produce another approved revision of the same issue.
  // The booking's marker must still identify a single destination in each.
  const revisions = await db.prepare(`SELECT id, email_body AS emailBody FROM campaign_revisions
    WHERE campaign_id = ? AND approved_at IS NOT NULL AND tracking_enabled = 1 AND instr(email_body, ?) > 0`)
    .bind(campaignId, id).all<{ id: string; emailBody: string }>();
  const destinations = revisions.results.flatMap(revision => {
    const link = sponsorLink(revision.emailBody, id);
    return link.kind === 'link' ? [{ revisionId: revision.id, destination: link.destination }] : [];
  });
  const counts = await db.prepare(`SELECT COUNT(f.id) AS clicks
    FROM json_each(?) s
    JOIN campaign_revision_links l ON l.revision_id = json_extract(s.value, '$.revisionId')
      AND l.destination_url = json_extract(s.value, '$.destination')
    JOIN link_click_facts f ON f.revision_link_id = l.id AND f.destination_url = l.destination_url
    JOIN recipient_steps r ON r.id = f.recipient_step_id AND r.revision_id = l.revision_id
    WHERE r.campaign_id = ? AND r.channel = 'email' AND f.automated = 0`)
    .bind(JSON.stringify(destinations), campaignId).first<{ clicks: number }>();
  return { ...details, clicks: counts?.clicks ?? 0 };
}

export type SponsoredIssue = BookedIssue;
export type SponsorshipReport = NonNullable<Awaited<ReturnType<typeof sponsorshipReport>>>;
