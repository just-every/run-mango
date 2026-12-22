import type { Database } from '@/core/platform/db/client';
import type { CompanyMailRoute, OutsideStatus } from '@/core/platform/adapters/rer-company-mail';

export type SwitchState = { outside: 'on' | 'off'; checkedAt: number; askedAt: number | null };
export type AddressState = { id: string; optOutCheckedAt: number | null; optOutSeenAt: number | null };
export type SendRecord = { route: CompanyMailRoute; messageKey: string; attemptedAt: number };

/** People Mango must never write to because they said stop. An address that only bounced said nothing. */
const stopped = `(a.channel_status='unsubscribed' OR (a.channel_status='suppressed' AND EXISTS(SELECT 1 FROM contact_suppressions s
  WHERE s.contact_id=a.contact_id AND s.channel='email'
    AND s.cause NOT IN ('hard-bounce','hard','three-consecutive-soft-bounces','suppressed','provider-suppression','import-cleaned-or-bounced'))))`;

export function createCompanyMailStore(database: Pick<Database, '$client'>) {
  const db = database.$client;
  return {
    async switchState(): Promise<SwitchState | null> {
      return db.prepare('SELECT outside,checked_at AS checkedAt,asked_at AS askedAt FROM company_mail_state WHERE id=1').first<SwitchState>();
    },
    /** Records the switch as the relay just reported it. Turning on releases the campaigns that waited for it. */
    async saveSwitch(outside: 'on' | 'off', now: number) {
      await db.batch([
        db.prepare(`INSERT INTO company_mail_state(id,outside,checked_at) VALUES(1,?,?)
          ON CONFLICT(id) DO UPDATE SET outside=excluded.outside,checked_at=excluded.checked_at`).bind(outside, now),
        db.prepare(`UPDATE recipient_steps SET next_attempt_at=?,updated_at=? WHERE ?='on' AND channel='email'
          AND transport_disposition='queued' AND last_error_code='company-mail-off' AND next_attempt_at>?`).bind(now, now, outside, now),
        db.prepare(`UPDATE campaign_channel_pauses SET resumed_at=?,updated_at=? WHERE ?='on' AND reason='company-mail-off' AND resumed_at IS NULL`)
          .bind(now, now, outside),
      ]);
    },
    /** True only for the first ask. An owner who later turns the switch off has decided, and is not asked again. */
    async recordAsk(now: number) {
      const asked = await db.prepare('UPDATE company_mail_state SET asked_at=? WHERE id=1 AND asked_at IS NULL').bind(now).run();
      return asked.meta.changes === 1;
    },

    async hold(route: CompanyMailRoute, now: number) {
      return db.prepare('SELECT held_until AS until,reason FROM company_mail_holds WHERE route=? AND held_until>?')
        .bind(route, now).first<{ until: number; reason: string }>();
    },
    async holdRoute(route: CompanyMailRoute, until: number, reason: string) {
      await db.prepare(`INSERT INTO company_mail_holds(route,held_until,reason) VALUES(?,?,?)
        ON CONFLICT(route) DO UPDATE SET held_until=MAX(held_until,excluded.held_until),reason=excluded.reason`).bind(route, until, reason).run();
    },
    /** The relay does not say whose limit was reached. One person's daily limit holds only that person; three
     * different people refused in a row is the company's, and holds the route. */
    async countLongLimit(route: CompanyMailRoute, until: number, reason: string) {
      await db.prepare(`INSERT INTO company_mail_holds(route,held_until,reason,long_limits) VALUES(?,0,?,1)
        ON CONFLICT(route) DO UPDATE SET long_limits=long_limits+1,reason=excluded.reason,
          held_until=CASE WHEN long_limits>=2 THEN MAX(held_until,?) ELSE held_until END`).bind(route, reason, until).run();
    },
    async clearHold(route: CompanyMailRoute) {
      await db.prepare('DELETE FROM company_mail_holds WHERE route=?').bind(route).run();
    },
    /** A campaign's waiting notice ends with the hold it described. */
    async releaseNotices(now: number) {
      await db.prepare(`UPDATE campaign_channel_pauses SET resumed_at=?,updated_at=? WHERE reason GLOB 'company-mail-*'
        AND reason<>'company-mail-off' AND resumed_at IS NULL AND resume_check_at<=?`).bind(now, now, now).run();
    },

    async address(email: string) {
      return db.prepare(`SELECT a.id,m.opt_out_checked_at AS optOutCheckedAt,m.opt_out_seen_at AS optOutSeenAt FROM contact_email_addresses a
        LEFT JOIN company_mail_addresses m ON m.address_id=a.id WHERE a.email=?`).bind(email).first<AddressState>();
    },
    async optOutsToGive(limit: number) {
      return (await db.prepare(`SELECT a.id,a.email FROM contact_email_addresses a LEFT JOIN company_mail_addresses m ON m.address_id=a.id
        WHERE a.channel_status IN ('unsubscribed','suppressed') AND ${stopped}
          AND (m.opt_out_settled_at IS NULL OR m.opt_out_settled_at<a.channel_status_at) LIMIT ?`)
        .bind(limit).all<{ id: string; email: string }>()).results;
    },
    /** Both sides hold these opt-outs. */
    async settleOptOuts(ids: string[], now: number) {
      await db.prepare(`INSERT INTO company_mail_addresses(address_id,opt_out_seen_at,opt_out_settled_at) SELECT value,?,? FROM json_each(?) WHERE 1
        ON CONFLICT(address_id) DO UPDATE SET opt_out_seen_at=COALESCE(opt_out_seen_at,excluded.opt_out_seen_at),opt_out_settled_at=excluded.opt_out_settled_at`)
        .bind(now, now, JSON.stringify(ids)).run();
    },
    /** This address, with the people waiting beside it, so one call answers for a whole list. */
    async optOutBatch(email: string, recipientStepId: string, staleBefore: number, limit: number) {
      const rows = await db.prepare(`SELECT DISTINCT r.destination AS email FROM recipient_steps r
        JOIN contact_email_addresses a ON a.email=r.destination LEFT JOIN company_mail_addresses m ON m.address_id=a.id
        WHERE r.step_id=(SELECT step_id FROM recipient_steps WHERE id=?) AND r.transport_disposition='queued' AND r.destination<>?
          AND COALESCE(m.opt_out_checked_at,0)<? LIMIT ?`).bind(recipientStepId, email, staleBefore, limit - 1).all<{ email: string }>();
      return [email, ...rows.results.map(row => row.email)];
    },
    async subscribedToCheck(staleBefore: number, limit: number) {
      return (await db.prepare(`SELECT a.email FROM contact_email_addresses a LEFT JOIN company_mail_addresses m ON m.address_id=a.id
        WHERE a.channel_status='subscribed' AND COALESCE(m.opt_out_checked_at,0)<? ORDER BY COALESCE(m.opt_out_checked_at,0) LIMIT ?`)
        .bind(staleBefore, limit).all<{ email: string }>()).results.map(row => row.email);
    },
    async saveOptOutAnswer(asked: string[], optedOut: string[], now: number, at: Record<string, number> = {}) {
      await db.batch([
        db.prepare(`INSERT INTO company_mail_addresses(address_id,opt_out_checked_at) SELECT id,? FROM contact_email_addresses
          WHERE email IN (SELECT value FROM json_each(?)) ON CONFLICT(address_id) DO UPDATE SET opt_out_checked_at=excluded.opt_out_checked_at`)
          .bind(now, JSON.stringify(asked)),
        // The relay's own time, so a sign-up made after the stop is not ended by it.
        db.prepare(`UPDATE company_mail_addresses SET opt_out_seen_at=COALESCE(opt_out_seen_at,stop.at) FROM
          (SELECT a.id,s.value->>'at' AS at FROM json_each(?) s JOIN contact_email_addresses a ON a.email=s.value->>'email') stop
          WHERE address_id=stop.id`).bind(JSON.stringify(optedOut.map(email => ({ email, at: at[email] ?? now })))),
      ]);
    },
    /** Opt-outs the relay reported that Mango has not recorded yet. */
    async optOutsToRecord(limit: number) {
      return (await db.prepare(`SELECT a.id,a.email,m.opt_out_seen_at AS seenAt FROM company_mail_addresses m JOIN contact_email_addresses a ON a.id=m.address_id
        WHERE m.opt_out_seen_at IS NOT NULL AND m.opt_out_settled_at IS NULL LIMIT ?`).bind(limit).all<{ id: string; email: string; seenAt: number }>()).results;
    },

    async saveSubscriber(email: string, subscriber: boolean, now: number) {
      await db.prepare(`INSERT INTO company_mail_addresses(address_id,subscriber,subscriber_checked_at) SELECT id,?,? FROM contact_email_addresses WHERE email=?
        ON CONFLICT(address_id) DO UPDATE SET subscriber=excluded.subscriber,subscriber_checked_at=excluded.subscriber_checked_at`)
        .bind(subscriber ? 1 : 0, now, email).run();
    },
    async subscribersToCheck(staleBefore: number, limit: number) {
      return (await db.prepare(`SELECT a.email FROM contact_email_addresses a LEFT JOIN company_mail_addresses m ON m.address_id=a.id
        WHERE a.channel_status='subscribed' AND COALESCE(m.subscriber_checked_at,0)<? ORDER BY COALESCE(m.subscriber_checked_at,0) LIMIT ?`)
        .bind(staleBefore, limit).all<{ email: string }>()).results.map(row => row.email);
    },
    /** How many of these addresses the relay's list holds, does not hold, or has not been asked about. */
    async routes(emails: string[]) {
      const known = new Map((await db.prepare(`SELECT a.email,m.subscriber FROM contact_email_addresses a JOIN company_mail_addresses m ON m.address_id=a.id
        WHERE a.email IN (SELECT value FROM json_each(?)) AND m.subscriber IS NOT NULL`).bind(JSON.stringify(emails))
        .all<{ email: string; subscriber: number }>()).results.map(row => [row.email, row.subscriber === 1]));
      return { outside: emails.filter(email => known.get(email) === false).length, unknown: emails.filter(email => !known.has(email)) };
    },

    async send(recipientStepId: string) {
      return db.prepare('SELECT route,message_key AS messageKey,attempted_at AS attemptedAt FROM company_mail_sends WHERE recipient_step_id=?')
        .bind(recipientStepId).first<SendRecord>();
    },
    /** One key per campaign reaches each person once. A second email step of the same campaign is its own message. */
    async messageKey(recipientStepId: string) {
      const row = await db.prepare(`SELECT r.campaign_id AS campaignId,(SELECT COUNT(*) FROM campaign_steps earlier JOIN campaign_steps s ON s.id=r.step_id
        WHERE earlier.revision_id=r.revision_id AND earlier.channel='email' AND earlier.sequence<s.sequence) AS earlier
        FROM recipient_steps r WHERE r.id=?`).bind(recipientStepId).first<{ campaignId: string; earlier: number }>();
      if (!row) throw new Error('This campaign email has no saved recipient.');
      return `campaign:${row.campaignId}${row.earlier ? `:${row.earlier + 1}` : ''}`;
    },
    async beginSend(recipientStepId: string, email: string, route: CompanyMailRoute, messageKey: string, now: number) {
      await db.prepare(`INSERT INTO company_mail_sends(recipient_step_id,address_id,route,message_key,attempted_at)
        VALUES(?,(SELECT id FROM contact_email_addresses WHERE email=?),?,?,?)
        ON CONFLICT(recipient_step_id) DO UPDATE SET attempted_at=excluded.attempted_at`).bind(recipientStepId, email, route, messageKey, now).run();
    },
    /** The relay refused it, so nothing holds the route or the key. */
    async forgetSend(recipientStepId: string) {
      await db.prepare('DELETE FROM company_mail_sends WHERE recipient_step_id=? AND outcome IS NULL').bind(recipientStepId).run();
    },
    async acceptSend(recipientStepId: string, messageId: string | undefined, now: number) {
      await db.prepare("UPDATE company_mail_sends SET outcome='accepted',message_id=?,checked_at=? WHERE recipient_step_id=?")
        .bind(messageId ?? null, now, recipientStepId).run();
    },
    async sendsToSettle(before: number, limit: number) {
      return (await db.prepare(`SELECT recipient_step_id AS id,message_id AS messageId FROM company_mail_sends
        WHERE outcome='accepted' AND message_id IS NOT NULL AND checked_at<? AND attempted_at>? ORDER BY checked_at LIMIT ?`)
        .bind(before, before - 2 * 86_400_000, limit).all<{ id: string; messageId: string }>()).results;
    },
    async settleSend(recipientStepId: string, result: OutsideStatus['sends'][number] | undefined, now: number) {
      await db.prepare('UPDATE company_mail_sends SET outcome=COALESCE(?,outcome),reason=COALESCE(?,reason),checked_at=? WHERE recipient_step_id=?')
        .bind(result?.outcome ?? null, result?.reason ?? null, now, recipientStepId).run();
    },
  };
}
export type CompanyMailStore = ReturnType<typeof createCompanyMailStore>;
