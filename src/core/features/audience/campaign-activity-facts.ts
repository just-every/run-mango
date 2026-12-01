import { marketingOccurrenceSql } from '@/core/features/lifecycle/marketing-history';
import { maxRecentCampaigns, type AudiencePredicate } from '@/core/features/lifecycle/rules';

const recordedSends = `SELECT c.id AS campaign_id, c.active_revision_id, (
  SELECT ${marketingOccurrenceSql} FROM recipient_steps r
  WHERE r.campaign_id=c.id AND ${marketingOccurrenceSql} <= ?
  ORDER BY ${marketingOccurrenceSql} LIMIT 1
) AS sentAt FROM campaigns c`;

export type ActivityCampaign = { id: string; name: string; sentAt: number };
export type ActivityLink = { id: string; sequence: number; label: string; revision: number };

export async function campaignActivityOptions(db: D1Database, now: Date) {
  return (await db.prepare(`SELECT s.campaign_id AS id, v.name, s.sentAt FROM (${recordedSends}) s
    JOIN campaign_revisions v ON v.id=s.active_revision_id
    WHERE s.sentAt IS NOT NULL ORDER BY s.sentAt DESC, s.campaign_id DESC`).bind(now.getTime()).all<ActivityCampaign>()).results;
}

export async function campaignActivityLinks(db: D1Database, campaignId: string, now: Date) {
  return (await db.prepare(`SELECT l.id, l.sequence, l.label, v.version AS revision
    FROM campaign_revision_links l JOIN campaign_revisions v ON v.id=l.revision_id
    WHERE v.campaign_id=? AND (l.destination_url LIKE 'https://%' OR l.destination_url LIKE 'http://%')
      AND EXISTS (SELECT 1 FROM recipient_steps r WHERE r.revision_id=v.id AND ${marketingOccurrenceSql} <= ?)
    ORDER BY v.version DESC, l.sequence`).bind(campaignId, now.getTime()).all<ActivityLink>()).results;
}

export function createCampaignActivityFacts(db: D1Database) {
  // Eligibility rechecks in a review use the very same as-of instant. Dispatch
  // supplies a fresh Date. Exclude the campaign being sent so its first
  // handoff cannot change the recent set for its remaining recipients.
  const recent = new WeakMap<Date, Map<string, Promise<string[]>>>();
  const named = new WeakMap<Date, Map<string, Promise<boolean>>>();
  function recentCampaigns(now: Date, campaignId = '') {
    const lookups = recent.get(now) ?? new Map<string, Promise<string[]>>();
    recent.set(now, lookups);
    let ids = lookups.get(campaignId);
    if (!ids) {
      ids = db.prepare(`SELECT campaign_id FROM (${recordedSends}) WHERE sentAt IS NOT NULL
        AND campaign_id<>?
        ORDER BY sentAt DESC, campaign_id DESC LIMIT ?`)
        .bind(now.getTime(), campaignId, maxRecentCampaigns).all<{campaign_id: string}>()
        .then(result => result.results.map(row => row.campaign_id));
      lookups.set(campaignId, ids);
    }
    return ids;
  }

  return {
    campaignActivityExists(campaignId: string, linkId: string | undefined, now: Date) {
      const checks = named.get(now) ?? new Map<string, Promise<boolean>>();
      named.set(now, checks);
      const key = JSON.stringify([campaignId, linkId]);
      let result = checks.get(key);
      if (!result) {
        result = linkId
          ? campaignActivityLinks(db, campaignId, now).then(links => links.some(link => link.id === linkId))
          : db.prepare(`SELECT 1 FROM recipient_steps r JOIN campaigns c ON c.id=r.campaign_id
            WHERE c.id=? AND ${marketingOccurrenceSql} <= ? LIMIT 1`).bind(campaignId, now.getTime()).first().then(Boolean);
        checks.set(key, result);
      }
      return result;
    },
    async segmentCampaignActivity(contactId: string, predicate: AudiencePredicate, now: Date, campaignId?: string) {
      const count = predicate.field === 'recentActivity' ? Number(predicate.value) : 1;
      const ids = predicate.field === 'recentActivity'
        ? (await recentCampaigns(now, campaignId)).slice(0, count)
        : [String(predicate.value)];
      const required = predicate.campaignMatch === 'all' ? count : 1;
      if (ids.length < required) return false;

      const sent = `MAX(CASE WHEN ${marketingOccurrenceSql} <= inputs.as_of THEN 1 ELSE 0 END)`;
      const delivered = `MAX(EXISTS (SELECT 1 FROM delivery_facts d WHERE d.recipient_step_id=r.id
        AND d.kind='delivered' AND d.provider_occurred_at<=inputs.as_of))`;
      const clicked = `MAX(EXISTS (SELECT 1 FROM link_click_facts f WHERE f.recipient_step_id=r.id
        AND f.automated=0 AND f.occurred_at<=inputs.as_of
        AND (inputs.link_id IS NULL OR f.revision_link_id=inputs.link_id)))`;
      const activity = {
        sent, delivered, clicked, 'clicked-link': clicked,
        'did-not-click': `${sent} AND NOT ${clicked}`,
      }[predicate.activity!];
      const row = await db.prepare(`WITH inputs(as_of, link_id) AS (VALUES (?, ?))
        SELECT COUNT(*) AS matched FROM (
          SELECT r.campaign_id FROM recipient_steps r CROSS JOIN inputs
          WHERE r.contact_id=? AND r.campaign_id IN (SELECT value FROM json_each(?))
          GROUP BY r.campaign_id HAVING ${activity}
        )`).bind(now.getTime(), predicate.linkId ?? null, contactId, JSON.stringify(ids)).first<{matched: number}>();
      return (row?.matched ?? 0) >= required;
    },
  };
}
