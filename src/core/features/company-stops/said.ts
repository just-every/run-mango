import { ownStopSql } from '../audience/public-resubscribe-policy';

/** Where a stop was said when it did not come to Mango first. The person's history keeps the words beside the stop. */
export const saidElsewhereId = (hash: string, at: number) => `said-elsewhere:${hash}:${at}`;
export const relayWords = 'The company’s mail relay';

/** Joins the words of a stop that came from elsewhere. `o` is the stop. */
export const saidElsewhereJoin = "LEFT JOIN contact_history h ON h.id='said-elsewhere:'||o.destination_hash||':'||o.occurred_at";
export const saidToSql = `COALESCE(h.detail,CASE WHEN o.reason='company-stop' THEN 'Another tool of the company'
  WHEN o.reason IN ('complained','complaint') THEN 'Mango, a letter marked as spam'
  WHEN o.reason='preference-unsubscribe' THEN 'Mango, the reader’s own preferences page'
  WHEN o.reason='operator-recorded-opt-out' THEN 'Mango, recorded by the company after the person asked'
  WHEN o.reason GLOB 'import-unsubscribed*' THEN 'Mango, an unsubscribe carried in from an earlier tool'
  ELSE 'Mango, the unsubscribe link in a letter' END)`;

/** An earlier tool's list repeats a stop the person had said here before. For the words of a refusal it is not their
 * latest word, unless they confirmed again in between. `o` is the stop, `email` the address it belongs to. */
export const repeatedStopSql = (email: string) => `(o.reason GLOB 'import-unsubscribed*' AND EXISTS(SELECT 1 FROM surviving_opt_outs p
  WHERE p.destination_hash=o.destination_hash AND p.channel=o.channel AND p.occurred_at<=o.occurred_at AND p.reason NOT GLOB 'import-unsubscribed*' AND ${ownStopSql('p')}
    AND NOT EXISTS(SELECT 1 FROM consent_evidence e WHERE e.channel='email' AND e.destination=${email} AND e.confirmed_at>p.occurred_at AND e.confirmed_at<=o.occurred_at)))`;

/** A person's own stop with no confirmed subscription after it. `a` is the address, `o` the stop. Mango gives these to
 * the company's mail relay, and no other block. The relay would hold a letter the person signed up for again. */
export const standingStopSql = `a.channel_status IN ('unsubscribed','suppressed') AND o.channel='email' AND ${ownStopSql('o')}
  AND NOT EXISTS(SELECT 1 FROM consent_evidence e WHERE e.channel='email' AND e.destination=a.email AND e.confirmed_at>o.occurred_at)`;

/** Where and when the person behind this address last said stop, for the words of a refusal. */
export async function whereSaid(db: D1Database, hash: string, email: string) {
  return db.prepare(`SELECT ${saidToSql} said_to,o.occurred_at at FROM surviving_opt_outs o ${saidElsewhereJoin}
    WHERE o.destination_hash=?1 AND o.channel='email' AND ${ownStopSql('o')} AND NOT ${repeatedStopSql('?2')}
    ORDER BY o.occurred_at DESC,o.reason='provider-unsubscribe' LIMIT 1`)
    .bind(hash, email).first<{ said_to: string; at: number }>();
}
export const saidOn = (at: number) => new Date(at).toISOString().slice(0, 10) + ' (UTC)';
