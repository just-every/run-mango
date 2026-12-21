import { relayPrefix, evidenceOffset } from './relay-evidence';
import type { AudienceSnapshot, NativeRow } from './import-types';

/** The person's latest consent for this address that they confirmed through Mango (a
 * confirmation link), when it is newer than every opt-out recorded for the address (if any).
 * A file row that does not opt the person out never lowers that consent. Consent evidence an
 * import carried has no Mango confirmation, so an import can never use it to outrank an opt-out,
 * and an unsubscribe the person made after that consent is newer. */
export function newerConfirmedConsent(before: AudienceSnapshot | undefined, email: string, optOuts: NativeRow[], channel: string = 'email') {
  if (!before) return undefined;
  const confirmed = new Set(before.tables.consent_confirmations.filter(row => row.channel === channel && row.confirmed_at !== null).map(row => row.consent_evidence_id));
  for (const row of before.tables.contact_history) {
    if (row.kind === 'confirmation-relay-requested' && typeof row.id === 'string' && row.id.startsWith(relayPrefix))
      confirmed.delete(row.id.slice(evidenceOffset));
  }
  const latest = before.tables.consent_evidence
    .filter(row => row.channel === channel && row.destination === email && row.confirmed_at !== null && confirmed.has(row.id))
    .sort((a, b) => Number(b.occurred_at) - Number(a.occurred_at))[0];
  return latest && Number(latest.occurred_at) > Math.max(-1, ...optOuts.map(row => Number(row.occurred_at))) ? latest : undefined;
}

const day = (consent: NativeRow) => new Date(Number(consent.occurred_at)).toISOString().slice(0, 10);
export const keptForConsent = (consent: NativeRow, optedOut: boolean) => optedOut
  ? `Kept: newer consent on ${day(consent)}. The earlier opt-out is not applied again.`
  : `Kept: consent confirmed in Mango on ${day(consent)}. This file's status does not lower it.`;
