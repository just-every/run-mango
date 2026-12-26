import { preferenceDay } from '../audience/preference-options';

/** Known occurrences alone feed activity, calendars and reports.
 * A start or deadline never supplies a missing time there. */
export const marketingOccurrenceSql = 'COALESCE(handed_off_at, provider_accepted_at, delivered_at)';

/** An email that left without a clear answer. Lookup expiry can leave a failed
 * row with outcome-unconfirmed. Legacy queued rows may retain a start even
 * after cancellation or expiry. A definite refusal clears that start. */
export const unresolvedHandoff = `${marketingOccurrenceSql} IS NULL AND (
  transport_disposition IN ('handoff-unknown','handed-off','accepted')
  OR (transport_disposition='failed' AND last_error_code='outcome-unconfirmed')
  OR (transport_disposition IN ('queued','skipped') AND handoff_started_at IS NOT NULL)
)`;

// An unclear email may have arrived, so the frequency rule counts it as
// received when its handoff started. A legacy row without that start counts
// from its deadline, the latest it could have left. The unclear row itself is
// never claimed or sent again.
const possibleReceiptSql = `CASE WHEN channel='email' AND ${unresolvedHandoff} THEN COALESCE(handoff_started_at, send_by_at) END`;

const frequencyTimeSql = `COALESCE(${marketingOccurrenceSql}, ${possibleReceiptSql})`;

export const marketingHistorySql = `MAX(${frequencyTimeSql}) last_at, MAX(${possibleReceiptSql}) unclear_at`;

export type MarketingHistoryRow = { last_at: number | null; unclear_at: number | null };

export function marketingHistory(row: MarketingHistoryRow) {
  return {
    lastMarketingAt: row.last_at === null ? undefined : new Date(row.last_at),
    /** The latest email ended without a clear answer from the provider. */
    lastUnclear: row.unclear_at !== null && row.unclear_at === row.last_at,
  };
}

// Recheck inside the approval and handoff writes. Only retained steps for
// the selected contact(s) participate. Bind the decision time and the
// same configured email window used for eligibility, both in milliseconds.
export const emailFrequencyConflict = `history.channel='email' AND ${frequencyTimeSql} > ? - MAX(
  ?,
  COALESCE((SELECT email_interval_days FROM subscriber_preferences
    WHERE contact_id=history.contact_id),0) * ${preferenceDay}
)`;

/** This very copy already left, or may have, for the same person or address. A join of two records moves
 * their sent rows to the one that stays. The frequency rule alone would forget it after its window. */
export const samePersonGotCopy = (row: string, destination: string) => `EXISTS (SELECT 1 FROM recipient_steps history
  WHERE history.step_id=${row}.step_id AND history.id<>${row}.id AND ${frequencyTimeSql} IS NOT NULL
    AND (history.contact_id=${row}.contact_id OR history.destination=${destination}))`;
