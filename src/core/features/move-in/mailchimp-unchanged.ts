import type { ImportState } from '../audience/import-state';
import { sourceProfile } from '../audience/import-snapshot';
import type { NormalizedImportRow } from '../audience/import-normalize';
import { recipientOptOuts } from '../audience/public-resubscribe-policy';

export const unchangedReason = 'Nothing changed in Mailchimp since this contact was last imported.';
const scopeColumns = [['brand_or_legal_sender', 'brandOrLegalSender'], ['message_category', 'messageCategory'],
  ['frequency_disclosure', 'frequencyDisclosure'], ['destination_jurisdiction', 'destinationJurisdiction']] as const;

/** True when a later export says nothing new about a contact: the same profile, name, phone and
 * status, and for a subscriber the same consent under a live attestation. Such a row is left out,
 * so a second export brings only what changed. */
export function unchangedMailchimpRow(state: ImportState, contactId: string, row: NormalizedImportRow, scope: Record<string, string>) {
  const tables = state.snapshots.get(contactId)?.tables;
  if (!tables) return false;
  const [contact] = tables.contacts;
  const profile = tables.contact_history.filter(item => item.kind === 'incumbent-profile')
    .sort((a, b) => Number(a.occurred_at) - Number(b.occurred_at) || String(a.id).localeCompare(String(b.id))).at(-1);
  if (profile?.detail !== sourceProfile(row) || contact.email_status !== row.status && !row.unconfirmed?.email) return false;
  if (row.displayName && row.displayName !== contact.display_name) return false;
  if (row.phone && !tables.contact_phones.some(item => item.phone_e164 === row.phone)) return false;
  if (Object.keys(row.propertyColumns ?? {}).length) return false;
  // Another file of this import can add an SMS restriction or the person's own opt-out to this row.
  if (row.phone && ['unsubscribed', 'suppressed'].includes(row.smsStatus) && row.smsStatus !== contact.sms_status) return false;
  if (row.optedOut?.some(channel => (channel === 'email' || row.phone) && !tables.surviving_opt_outs.some(item => item.channel === channel
    && recipientOptOuts([{ id: String(item.id), reason: String(item.reason), createdAt: new Date(Number(item.created_at)) }])))) return false;
  if (row.status === 'unsubscribed' || row.status === 'suppressed') return tables.surviving_opt_outs.some(item => item.channel === 'email');
  if (row.status !== 'subscribed') return true;
  return tables.incumbent_consent_links.some(link => {
    const evidence = tables.consent_evidence.find(item => item.id === link.id);
    return evidence?.destination === row.email && link.evidence_at === row.incumbent?.evidenceAt && state.activeAttestations.has(String(link.attestation_id))
      && scopeColumns.every(([column, field]) => evidence[column] === scope[field]);
  });
}
