import { sourcePresets } from '../../move-in/csv-sources';
import { kitPreset } from '../../move-in/kit-contacts';
import type { NormalizedImportRow } from '../import-normalize';
import type { AudienceSnapshot } from '../import-types';

const proof = ['consent_evidence', 'consent_capture_metadata', 'consent_confirmations', 'incumbent_consent_links'];
const statuses: Record<string, string[]> = { contacts: ['email_status', 'sms_status'], contact_email_addresses: ['channel_status'], contact_phones: ['channel_status'] };
const asks = (status: unknown) => status === 'subscribed' || status === 'pending';

export const awaitingOwner = 'The owner has not confirmed the consent for this file, so it subscribes nobody. Whoever Mango already mails stays as they are.';

/** A Mango export can carry its own email scopes. An answer for one list cannot
 * authorize an embedded permission for another. Leave every SMS record alone. */
function reviewLedgerEmail(row: NormalizedImportRow, tables: AudienceSnapshot['tables'], scope: Record<string,string>) {
  const email = tables.consent_evidence?.filter(item => item.channel === 'email') ?? [];
  if (email.every(item => item.brand_or_legal_sender === scope.brandOrLegalSender
    && item.message_category === scope.messageCategory && item.frequency_disclosure === scope.frequencyDisclosure
    && item.destination_jurisdiction === scope.destinationJurisdiction
    && (!scope.consentText || item.consent_text === scope.consentText)
    && (!scope.consentVersion || item.consent_version === scope.consentVersion))) return;
  const ids = new Set(email.map(item => item.id));
  for (const table of proof) if (tables[table]) {
    tables[table] = tables[table].filter(item => !ids.has(table === 'consent_confirmations' ? item.consent_evidence_id : item.id));
  }
  if (asks(row.status)) row.status = 'non-subscribed';
  for (const contact of tables.contacts ?? []) if (asks(contact.email_status)) contact.email_status = 'non-subscribed';
  for (const address of tables.contact_email_addresses ?? []) if (asks(address.channel_status)) address.channel_status = 'non-subscribed';
  row.warnings.push('The exported email permission differs from the scope the owner reviewed. Review this contact separately.');
}

/** A row an agent sent never subscribes anyone on the file's word alone. Until the owner has confirmed
 * the file's consent, its subscriptions and consent records are left out; opt-outs, suppressions and
 * every other detail stay. */
export function gateConsent(row: NormalizedImportRow, preset: string, affirmed: boolean, scope: Record<string,string> = {}) {
  const tables = row.ledger?.tables;
  const ledgerAsks = tables && (proof.some(table => tables[table]?.length) || Object.entries(statuses).some(([table, columns]) => tables[table]?.some(item => columns.some(column => asks(item[column])))));
  const provable = Object.hasOwn(sourcePresets, preset) || row.asksConsent || Boolean(row.values.occurred_at && row.values.confirmed_at);
  // Somebody who never confirmed in Kit waits for their own click, not for the owner's word.
  const unconfirmedInKit = preset === kitPreset && row.status === 'pending';
  if (!ledgerAsks && !(asks(row.status) && provable && !unconfirmedInKit) && !asks(row.smsStatus)) return;
  row.asksConsent = true;
  if (affirmed) {
    if (tables) reviewLedgerEmail(row, tables, scope);
    return;
  }
  row.unconfirmed = { email: Boolean(row.unconfirmed?.email) || asks(row.status), sms: asks(row.smsStatus) };
  if (asks(row.status)) row.status = 'non-subscribed';
  if (asks(row.smsStatus)) row.smsStatus = 'non-subscribed';
  if (tables) {
    for (const table of proof) tables[table] = [];
    for (const [table, columns] of Object.entries(statuses)) for (const item of tables[table] ?? []) for (const column of columns) if (asks(item[column])) item[column] = 'non-subscribed';
  }
  row.warnings.push(awaitingOwner);
}
