import { csvRows } from '../audience/csv';

// Mailchimp's audience export is one file per status with no status column, so the
// file supplies the status. Only the subscribed file can carry source-held consent.
export const mailchimpPresets = {
  'mailchimp-subscribed': 'subscribed',
  'mailchimp-unsubscribed': 'unsubscribed',
  'mailchimp-non-subscribed': 'non-subscribed',
  'mailchimp-cleaned': 'suppressed',
} as const;
export type MailchimpPreset = keyof typeof mailchimpPresets;
export const mailchimpSourceNames = Object.fromEntries(Object.keys(mailchimpPresets).map(preset => [preset, 'Mailchimp'])) as Record<MailchimpPreset, string>;
export const mailchimpLabels: Record<MailchimpPreset, string> = {
  'mailchimp-subscribed': 'Mailchimp subscribed file',
  'mailchimp-unsubscribed': 'Mailchimp unsubscribed file',
  'mailchimp-non-subscribed': 'Mailchimp non-subscribed file',
  'mailchimp-cleaned': 'Mailchimp cleaned file',
};

export function isMailchimpPreset(preset: string): preset is MailchimpPreset {
  return Object.hasOwn(mailchimpPresets, preset);
}

/** Kept on the contact's import record, or as its email and tags, rather than as profile fields. */
const heldElsewhere = new Set(['email address', 'tags', 'optin_time', 'optin_ip', 'confirm_time', 'confirm_ip']);

/** TAGS holds quoted names, and a name may itself contain a comma. */
export function tagNames(cell: string) {
  if (!cell.trim()) return [];
  let names: string[];
  try { names = csvRows(cell.trim()).flat(); } catch { names = cell.replaceAll('"', '').split(','); }
  return [...new Set(names.map(name => name.trim()).filter(Boolean))];
}

/** The file's status, unless a status column is more restrictive. Every other filled column,
 * merge fields and groups alike, stays a profile field: the export does not say which is which. */
export function mailchimpContactRow(preset: MailchimpPreset, raw: Record<string, string>, mapped: Record<string, string>, stated: { status: string; unknown: boolean } | undefined, rank: Record<string, number>) {
  const own = mailchimpPresets[preset];
  const status = stated && rank[stated.status] > rank[own] ? stated.status : own;
  const fields = Object.fromEntries(Object.entries(raw).filter(([name, value]) => value.trim() && !heldElsewhere.has(name)));
  return {
    status, unknown: Boolean(stated?.unknown && status === 'non-subscribed'), warnings: [], smsStatus: undefined,
    values: { ...mapped, source_status: status, source_properties_json: JSON.stringify(fields), source_tags_json: JSON.stringify(tagNames(raw.tags ?? '')) },
  };
}
