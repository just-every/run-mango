import type { Channel } from './service';
import { preferenceDay } from './preference-options';

export type PreferenceCampaign = { messageCategory: string; senderName: string };
export type PreferenceRestriction = {
  pausedUntil: number;
  emailIntervalDays: number;
  topicUnsubscribed: number;
};

export async function readPreferenceRestriction(db: D1Database, contactId: string, campaign?: PreferenceCampaign) {
  return db.prepare(`SELECT COALESCE(p.paused_until,0) AS pausedUntil,
    COALESCE(p.email_interval_days,0) AS emailIntervalDays,
    EXISTS (SELECT 1 FROM subscriber_topic_opt_outs t WHERE t.contact_id=c.id AND t.sender=? AND t.topic=?) AS topicUnsubscribed
    FROM contacts c LEFT JOIN subscriber_preferences p ON p.contact_id=c.id WHERE c.id=?`)
    .bind(campaign?.senderName ?? null, campaign?.messageCategory ?? null, contactId).first<PreferenceRestriction>();
}

export function preferenceExclusions(
  restriction: PreferenceRestriction | null, channel: Channel, now: Date, lastMarketingAt?: Date,
) {
  const reasons: string[] = [];
  if (!restriction) return reasons;
  if (channel === 'email' && restriction.topicUnsubscribed) reasons.push('topic-unsubscribed');
  if (restriction.pausedUntil > now.getTime()) reasons.push('paused-by-recipient');
  if (channel === 'email' && lastMarketingAt && now.getTime() - lastMarketingAt.getTime() < restriction.emailIntervalDays * preferenceDay) {
    reasons.push('recipient-frequency-window');
  }
  return reasons;
}

/** A merge keeps the most restrictive setting from either contact. */
export function mergePreferenceStatements(db: D1Database, survivorId: string, mergedId: string, at: number) {
  return [
    db.prepare(`INSERT INTO subscriber_preferences(contact_id,email_interval_days,paused_until,revision,updated_at)
      SELECT ?,email_interval_days,paused_until,?,? FROM subscriber_preferences WHERE contact_id=?
      ON CONFLICT(contact_id) DO UPDATE SET email_interval_days=max(email_interval_days,excluded.email_interval_days),
        paused_until=max(paused_until,excluded.paused_until),revision=excluded.revision,updated_at=excluded.updated_at`)
      .bind(survivorId, mergedId, at, mergedId),
    db.prepare(`INSERT INTO subscriber_topic_opt_outs(contact_id,sender,topic,occurred_at)
      SELECT ?,sender,topic,occurred_at FROM subscriber_topic_opt_outs WHERE contact_id=?
      ON CONFLICT(contact_id,sender,topic) DO NOTHING`).bind(survivorId, mergedId),
  ];
}
