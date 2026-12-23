import { sourcePresets } from '../../move-in/csv-sources';
import { kitPreset } from '../../move-in/kit-contacts';
import type { NormalizedImportRow } from '../import-normalize';

const proof = ['consent_evidence', 'consent_capture_metadata', 'consent_confirmations', 'incumbent_consent_links'];
const statuses: Record<string, string[]> = { contacts: ['email_status', 'sms_status'], contact_email_addresses: ['channel_status'], contact_phones: ['channel_status'] };
const asks = (status: unknown) => status === 'subscribed' || status === 'pending';

export const awaitingOwner = 'The owner has not confirmed the consent for this file, so it subscribes nobody. Whoever Mango already mails stays as they are.';

/** A row an agent sent never subscribes anyone on the file's word alone. Until the owner has confirmed
 * the file's consent, its subscriptions and consent records are left out; opt-outs, suppressions and
 * every other detail stay. */
export function gateConsent(row: NormalizedImportRow, preset: string, affirmed: boolean) {
  const tables = row.ledger?.tables;
  const ledgerAsks = tables && (proof.some(table => tables[table]?.length) || Object.entries(statuses).some(([table, columns]) => tables[table]?.some(item => columns.some(column => asks(item[column])))));
  // A plain CSV can only subscribe a row that carries its own opt-in and confirmation times.
  const provable = Object.hasOwn(sourcePresets, preset) || Boolean(row.values.occurred_at && row.values.confirmed_at);
  // Somebody who never confirmed in Kit waits for their own click, not for the owner's word.
  const unconfirmedInKit = preset === kitPreset && row.status === 'pending';
  if (!ledgerAsks && !(asks(row.status) && provable && !unconfirmedInKit) && !asks(row.smsStatus)) return;
  row.asksConsent = true;
  if (affirmed) return;
  row.unconfirmed = { email: asks(row.status), sms: asks(row.smsStatus) };
  if (asks(row.status)) row.status = 'non-subscribed';
  if (asks(row.smsStatus)) row.smsStatus = 'non-subscribed';
  if (tables) {
    for (const table of proof) tables[table] = [];
    for (const [table, columns] of Object.entries(statuses)) for (const item of tables[table] ?? []) for (const column of columns) if (asks(item[column])) item[column] = 'non-subscribed';
  }
  row.warnings.push(awaitingOwner);
}
