import { attestedCountryMatches, type IncumbentFile } from '../move-in/incumbent-policy';
import { isPlainStatusHeader, plainKey, plainScopeHeader } from './import-mapping';
import type { NormalizedImportRow } from './import-normalize';
import { timestamp } from './import-time';

const affirmative = new Set(['subscribed', 'confirmed', 'yes', 'true', '1', 'opt-in', 'opted-in', 'optin', 'consented', 'granted', 'explicit', 'explicit-opt-in']);
const refused = new Set(['no', 'false', '0', 'n', 'never', 'denied', 'refused', 'declined', 'not-subscribed',
  'never-subscribed', 'no-consent', 'not-given', 'not-opted-in', 'not-granted', 'none', 'unknown', 'not-sure']);
const withdrawn = new Set(['unsubscribe', 'unsubscribed', 'stop', 'stopped', 'withdrawn', 'withdrawal', 'revoked',
  'opt-out', 'opted-out', 'optout', 'do-not-email', 'do-not-contact']);
const word = (value: string) => value.trim().toLowerCase().replace(/[_\s]+/g, '-');

export function plainStatus(value: string) {
  if (affirmative.has(value)) return 'subscribed';
  if (refused.has(value)) return 'non-subscribed';
  if (withdrawn.has(value)) return 'unsubscribed';
}

/** Read every permission column, even when another column is selected. A preset, date or
 * blank cell never supplies the affirmative answer for a single opt-in. */
export function plainStatuses(original: Record<string, string>, mapping: Record<string, string>) {
  const selected = mapping.status?.trim().toLowerCase();
  const date = mapping.occurred_at?.trim().toLowerCase();
  // "Opt-in" may itself be the mapped date column. Its timestamp is never a status.
  const fields = Object.entries(original).filter(([name, value]) =>
    (name === selected || isPlainStatusHeader(name)) && !(name === date && /^\d{4}-\d\d-\d\d/.test(value.trim())));
  const statuses = [...new Set(fields.map(([, value]) => word(value)).filter(Boolean))];
  return { statuses, explicit: statuses.some(value => affirmative.has(value)), hasColumn: fields.length > 0 };
}

// Every shop names these columns its own way, so the words around the stop are read too: opt_out_date, has_opted_out.
// A channel of its own (sms_opt_out) and a link (unsubscribe_url) are no email stop.
const around = 'is|has|was|date|time|email|marketing|newsletter|consent|permission|user|contact|customer|subscriber|list|mailing';
const after = 'at|on|by|date|time|timestamp|utc|status|state|flag|requested|marketing|email|emails|newsletter';
const stopColumn = new RegExp(`^(?:${around})*(?:unsub|unsubscribed?|optout|optedout|withdraw|withdrawn|withdrawal|withdrew|revoked|donot(?:e?mail|contact|send|market)|requestedstop|stop|stopped)(?:${after}|reason)*$`);
const blockColumn = new RegExp(`^(?:${around}|hard|spam|abuse)*(?:bounced?|suppressed|suppression|blocked|blocklisted|blacklisted|complaint|complained)(?:${after})*$`);
const stillMailed = new Set(['subscribed', 'still-subscribed', 'opted-in', 'opt-in', 'active', 'not-unsubscribed', 'soft']);

/** What a filled-in column of the shop's own list says against mailing this person. */
export function plainRestriction(header: string, value: string) {
  if (stillMailed.has(value)) return;
  const name = plainKey(header);
  if (stopColumn.test(name)) return 'unsubscribed';
  if (blockColumn.test(name)) return 'suppressed';
}

const scopeFields: Record<string, string> = {
  brand_or_legal_sender: 'brandOrLegalSender', message_category: 'messageCategory',
  frequency_disclosure: 'frequencyDisclosure', destination_jurisdiction: 'destinationJurisdiction',
  consent_version: 'consentVersion', consent_text: 'consentText',
};

// A second mapping cannot hide a conflicting disclosure in the original file.
function fitsScope(original: Record<string, string>, values: Record<string, string>, scope: Record<string, string>) {
  const matches = (field: string, value: string) => !value?.trim() || value.trim() === scope[scopeFields[field]].trim();
  return Object.keys(scopeFields).every(field => matches(field, values[field])) &&
    Object.entries(original).every(([header, value]) => {
      const field = plainScopeHeader(header);
      return !field || matches(field, value);
    });
}

function eventTime(value: string) {
  if (!value?.trim()) return null;
  // Date.parse treats bare numbers as dates and rolls invalid calendar days forward.
  const day = /^(\d{4}-\d\d-\d\d)(?:[ T]|$)/.exec(value.trim())?.[1];
  if (/^\d+$/.test(value.trim()) || day && new Date(timestamp(day)!).toISOString().slice(0, 10) !== day)
    throw new Error(`Invalid timestamp: ${value}`);
  return timestamp(value);
}

/** An independent confirmation still works as before. Otherwise the owner's statement
 * can cover a recorded, affirmative opt-in, never a guessed status or an export date. */
export function plainPermission(row: NormalizedImportRow, original: Record<string, string>, status: ReturnType<typeof plainStatuses>,
  source: IncumbentFile | undefined, scope: Record<string, string> = {}, agent: boolean) {
  if (!row.email || row.status !== 'subscribed') return;
  const { values } = row;
  const off = (reason: string) => {
    row.status = 'non-subscribed';
    row.warnings.push(reason);
    // An unproved subscription contributes no permission to an existing contact.
    row.unconfirmed = { email: true, sms: false };
  };
  const at = eventTime(values.occurred_at), confirmed = eventTime(values.confirmed_at);
  if (at && confirmed && confirmed < at) throw new Error('Confirmation precedes opt-in.');
  if (!at || at > Date.now() || confirmed && confirmed > Date.now()) return off('A valid original opt-in time and any confirmation must be in the past.');
  if (!status.explicit && (!confirmed || status.hasColumn)) return off('No affirmative email permission was recorded in this row.');
  if (!confirmed && !values.capture_method?.trim()) return off('Map the original capture method for an owner-attested opt-in.');
  if (!confirmed || agent || source?.id) row.asksConsent = true;
  if (row.asksConsent && !source?.accepted) return off(source?.reason ?? 'attestation-missing');
  if (Object.values(scopeFields).some(field => !scope[field]?.trim())) return off('Enter the original email consent scope, wording and version.');
  if (!fitsScope(original, values, scope)) {
    return off('The original consent in this row differs from the reviewed scope or wording. Review it separately.');
  }
  if (confirmed) {
    row.emailEvidence = 'confirmed';
    return;
  }
  if (!source?.accepted || source.requireConfirmation) return off('You chose to require a separate confirmation. This row has none.');
  if (/^(abuse|postmaster)@/i.test(row.email)) return off('reserved-role-mailbox');
  if (values.country?.trim() && !attestedCountryMatches(values.country, scope.destinationJurisdiction)) return off('outside-attested-jurisdiction');
  row.emailEvidence = 'owner-attested';
  row.incumbent = {
    id: source.id, evidenceAt: at, timeQuality: 'OPTIN_TIME', source: `Owner-attested CSV: ${row.file} row ${row.row}`,
    facts: { EVIDENCE_KIND: 'owner-attested', OPTIN_TIME: values.occurred_at, SOURCE_METHOD: values.capture_method, SOURCE_STATUS: values.source_status },
  };
}

export const unknownStatus = 'Unknown source email status';
/** A row whose status Mango cannot read may be this person's refusal. Until somebody has read it,
 * no other row of the owner's own list subscribes the same address. */
export function holdUnclear(rows: NormalizedImportRow[], plainFiles: ReadonlySet<string>) {
  const unclear = new Set(rows.filter(row => row.email && row.reason?.startsWith(unknownStatus)).map(row => row.email));
  for (const row of rows) {
    if (row.reason || row.status !== 'subscribed' || !plainFiles.has(row.file) || !unclear.has(row.email)) continue;
    row.status = 'non-subscribed';
    row.warnings.push('Another row for this address has a status Mango cannot read. Check that row before this person is subscribed.');
    row.unconfirmed = { email: true, sms: false };
    delete row.incumbent;
    delete row.emailEvidence;
    delete row.asksConsent;
  }
}
