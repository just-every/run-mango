import { preferenceDay } from '../audience/preference-options';
import { marketingFrequencyWindowMs } from './policies';

/** Occurrences alone feed activity, calendars and known frequency windows.
 * A start, deadline or reconciliation clock never supplies a missing time. */
export const marketingOccurrenceSql = 'COALESCE(handed_off_at, provider_accepted_at, delivered_at)';

// Keep this independent of MAX(occurrence): an older known send must not
// hide a later lost response. Lookup expiry can leave a failed row with
// outcome-unconfirmed. Legacy queued rows may retain a start even after
// cancellation or expiry. A definite transport refusal clears that start.
const unresolvedHandoff = `${marketingOccurrenceSql} IS NULL AND (
  transport_disposition IN ('handoff-unknown','handed-off','accepted')
  OR (transport_disposition='failed' AND last_error_code='outcome-unconfirmed')
  OR (transport_disposition IN ('queued','skipped') AND handoff_started_at IS NOT NULL)
)`;

export const marketingHistorySql = `MAX(${marketingOccurrenceSql}) occurred_at,
  COUNT(*) FILTER (WHERE channel='email' AND ${unresolvedHandoff}) unresolved`;

export type MarketingHistoryRow = { occurred_at: number | null; unresolved: number };

export function marketingHistory(row: MarketingHistoryRow) {
  return {
    lastMarketingAt: row.occurred_at === null ? undefined : new Date(row.occurred_at),
    unresolvedHandoff: row.unresolved > 0,
  };
}

// Recheck inside the approval and handoff writes. Only retained steps for
// the selected contact(s) participate. Bind the decision time in millis.
export const emailFrequencyConflict = `history.channel='email' AND (
  (${unresolvedHandoff}) OR ${marketingOccurrenceSql} > ? - MAX(
    ${marketingFrequencyWindowMs('email')},
    COALESCE((SELECT email_interval_days FROM subscriber_preferences
      WHERE contact_id=history.contact_id),0) * ${preferenceDay}
  )
)`;
