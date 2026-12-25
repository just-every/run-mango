import { parseCsv } from '../audience/csv';
import { isMailchimpPreset, tagNames } from './mailchimp-contacts';

// Kit's subscriber export states each person's status in its own column, so one preset
// reads every file, however the owner filtered it or Kit split it.
export const kitPreset = 'kit';
/** Lists an owner exports again until the change-over. Unchanged people are left alone, and a phone
 * is whatever somebody typed, never an identity. */
export const isListExport = (preset: string) => preset === kitPreset || isMailchimpPreset(preset);

/** The words of Kit's subscriber pages and of its API. */
const statuses: Record<string, string> = {
  confirmed: 'subscribed', active: 'subscribed',
  unconfirmed: 'pending', inactive: 'pending',
  unsubscribed: 'unsubscribed', cancelled: 'unsubscribed', canceled: 'unsubscribed',
  bounced: 'suppressed', complained: 'suppressed', blocked: 'suppressed',
};
/** Kept as the contact's email, status and tags, rather than as profile fields. */
const heldElsewhere = new Set(['email address', 'email', 'status', 'tags']);
const stated = (written = '') => {
  const word = written.trim().toLowerCase();
  return { word, status: Object.hasOwn(statuses, word) ? statuses[word] : undefined };
};

/** Only a file that says somebody is confirmed asks for the owner's word on consent. A chosen status column goes before one named Status. */
export function kitHoldsConfirmed(csv: string, chosen = '') {
  const column = chosen.trim().toLowerCase();
  try { return parseCsv(csv).some(row => stated(row[column] || row.status).status === 'subscribed'); } catch { return true; }
}

/** Every other filled column stays a profile field. The created date is the profile's, never an opt-in time. */
export function kitContactRow(raw: Record<string, string>, mapped: Record<string, string>) {
  const { word, status } = stated(mapped.status || raw.status);
  const fields = Object.fromEntries(Object.entries(raw).filter(([name, value]) => value.trim() && !heldElsewhere.has(name)));
  return {
    status: status ?? 'non-subscribed', unknown: !status, warnings: [], smsStatus: undefined,
    values: { ...mapped, source_status: word || 'source-status-missing', source_properties_json: JSON.stringify(fields), source_tags_json: JSON.stringify(tagNames(raw.tags ?? '')) },
  };
}
