import { createBusinessSettings } from '../../../vendor/base/business-settings/index.ts';
import { isIanaTimeZone } from '@/core/features/lifecycle/schedule';
import { ulid } from '@/core/shared/ids';
import { productConfig } from '@/ext/config';
import type { NewsletterZone, ZoneChange, ZoneKept } from './newsletter-zone';

const audited = "entity_type='settings' AND entity_id='newsletter-time-zone'";

/** The owner's choice lives in Base's business settings. Until there is one, src/ext/config.ts supplies the starting value. */
export async function newsletterTimeZone(db: D1Database): Promise<NewsletterZone> {
  const settings = createBusinessSettings({ db, business: { settings: 1, values: ['display_name'] } });
  const [choice, history] = await Promise.all([
    settings.resolve('timezone', null) as Promise<string | null>,
    db.prepare(`SELECT DISTINCT detail_json->>'from' AS zone FROM lifecycle_audit_entries WHERE ${audited}`).all<{ zone: string }>(),
  ]);
  const timeZone = choice ?? productConfig.storeTimezone;
  if (!isIanaTimeZone(timeZone)) throw new Error('productConfig.storeTimezone must be a valid IANA time zone.');
  return { timeZone, chosen: choice !== null, former: history.results.map(row => row.zone).filter(zone => zone !== timeZone) };
}

/** Letters, drafts and schedules that already hold a time. None of them is written by a change. */
const keptCounts = `SELECT
  (SELECT COUNT(*) FROM campaigns c JOIN campaign_revisions r ON r.id=c.active_revision_id
    WHERE r.state='approved' AND c.state IN ('scheduled','paused','dispatching')
      AND NOT EXISTS (SELECT 1 FROM welcome_nodes WHERE revision_id=r.id)
      AND NOT EXISTS (SELECT 1 FROM customer_flow_nodes WHERE revision_id=r.id)
      AND EXISTS (SELECT 1 FROM campaign_steps s LEFT JOIN step_dispatches d ON d.step_id=s.id AND d.revision_id=r.id
        WHERE s.revision_id=r.id AND (d.state IS NULL OR d.state<>'completed') AND COALESCE(s.dispatch_until,s.send_by_at)>?1)) AS scheduledLetters,
  (SELECT COUNT(DISTINCT r.campaign_id) FROM campaign_revisions r JOIN campaign_steps s ON s.revision_id=r.id
    JOIN campaigns c ON c.id=r.campaign_id WHERE r.state='draft' AND c.state IN ('draft','scheduled')) AS timedDrafts,
  (SELECT COUNT(*) FROM campaign_recurrences WHERE enabled=1) AS recurringSchedules`;

/** `commit` runs the statements as one guarded batch; the first is the setting itself. */
export async function changeNewsletterTimeZone(db: D1Database, timeZone: string, actor: { type: 'operator' | 'agent'; id: string },
  commit: (statements: D1PreparedStatement[]) => Promise<D1Result[]>): Promise<ZoneChange> {
  const now = Date.now(), before = await newsletterTimeZone(db);
  let kept: ZoneKept | undefined;
  const settings = createBusinessSettings({ business: { settings: 1, values: ['display_name', 'timezone'] }, db: {
    prepare: query => db.prepare(query),
    async batch(statements: D1PreparedStatement[]) {
      const id = ulid(now);
      const results = await commit([...statements,
        db.prepare(`INSERT INTO lifecycle_audit_entries (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
          VALUES (?,?,'settings','newsletter-time-zone','newsletter.time-zone-changed',?,?,?,?,?)`)
          .bind(id, id, actor.type, actor.id, JSON.stringify({ from: before.timeZone, to: timeZone }), now, now),
        db.prepare(keptCounts).bind(now),
      ]);
      kept = results[statements.length + 1].results[0] as ZoneKept;
      return results;
    },
  } as D1Database });
  await settings.setOverride('timezone', timeZone, actor.id);
  return { timeZone, chosen: true, previous: before.timeZone, kept: kept!,
    former: [...new Set([...before.former, before.timeZone])].filter(zone => zone !== timeZone) };
}
