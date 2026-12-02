import { canonicalEmail, canonicalPhone } from '../audience/identity';
import { calendarDate } from '../audience/properties/validation';
import type { NormalizedImportRow } from '../audience/import-normalize';
import type { ImportFile } from '../audience/import-types';

export const klaviyoProfiles = 'klaviyo-profiles';
export const klaviyoSuppressions = 'klaviyo-suppressions';

const column = (name: string) => name.trim().toLowerCase();
const consent = 'email marketing consent';

export function checkKlaviyoHeaders(file: ImportFile, headers: string[], files: ImportFile[]) {
  if (![klaviyoProfiles,klaviyoSuppressions,'klaviyo'].includes(file.preset)) return;
  const fields = new Set(headers.map(column));
  if (file.preset==='klaviyo') {
    if (fields.has(consent)) throw new Error('Use the Klaviyo profiles preset for a CSV with Email Marketing Consent.');
    return;
  }
  if (!fields.has('email') && !fields.has('email address')) throw new Error('A Klaviyo export requires an Email column.');
  if (file.preset === klaviyoProfiles) {
    if (!fields.has(consent)) throw new Error('Include Email Marketing Consent in the Klaviyo profiles export.');
    if (!files.some(input => input.preset === klaviyoSuppressions)) {
      throw new Error('Review the Klaviyo profiles CSV with the full global suppressions CSV. For an empty suppression export, include its header-only CSV.');
    }
  } else if (fields.has(consent)) {
    throw new Error('Use the Klaviyo profiles preset for a CSV with Email Marketing Consent.');
  }
}

function consentStatus(value: string) {
  switch (value.trim().toLowerCase().replace(/[\s_-]+/g, ' ')) {
    case 'subscribe':
    case 'subscribed': return 'subscribed';
    case 'unsubscribe':
    case 'unsubscribed': return 'unsubscribed';
    case 'never subscribe':
    case 'never subscribed':
    case '': return 'non-subscribed';
    default: return null;
  }
}

/** A custom profile column can have the same name as a generic CSV mapping.
 * Bind channel identities and geography to Klaviyo's own export columns. */
export function klaviyoMapping(headers:string[], preset:string, requested:Record<string,string> = {}) {
  const find = (name:string) => headers.find(header => column(header) === name) ?? '';
  const profile = preset === klaviyoProfiles;
  const native:Record<string,string> = {
    email:find('email') || find('email address'),
    phone:profile ? find('phone number') : '',
    country:profile ? find('country') : '',
    status:profile ? find(consent) : '',
    occurred_at:profile ? find('email marketing consent timestamp') : '',
    sms_status:profile ? find('sms marketing consent') : '',
    first_name:profile ? find('first name') : '',
    last_name:profile ? find('last name') : '',
  };
  // Keep explicit name and typed-property mappings. A cleared or changed
  // identity cannot redirect a source opt-out to a different destination.
  for (const [field,header] of Object.entries(requested)) {
    if (field.startsWith('property:') || field==='first_name' || field==='last_name') {
      if (header && !headers.includes(header)) throw new Error(`The selected Klaviyo column for ${field} is missing.`);
      native[field] = header;
    } else if (header !== (native[field] ?? '')) {
      throw new Error(`Klaviyo does not map ${field} from a different column. Use the original export field.`);
    }
  }
  return native;
}

/** Klaviyo exports timezone offsets or a timezone-less UTC date and time.
 * Reject calendar rollover and locale guesses before granting consent. */
export function klaviyoTimestamp(value:string) {
  const match = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(value.trim());
  if (!match || !calendarDate(match[1])) return null;
  const [,date,hour,minute,second,fraction='',zone='Z'] = match;
  const time = Date.parse(`${date}T${hour}:${minute}:${second}${fraction}${zone}`);
  return Number.isFinite(time) ? time : null;
}

function klaviyoIdentity(value:string, normalize:typeof canonicalEmail, label:string, warnings:string[]) {
  try { return normalize(value) ?? ''; }
  catch {
    warnings.push(`Invalid Klaviyo ${label}. The original value is retained as a source field.`);
    return '';
  }
}

export function klaviyoCsvRow(preset: string, raw: Record<string, string>, mapped: Record<string, string>) {
  const suppression = preset === klaviyoSuppressions;
  const emailConsent = mapped.status;
  const status = suppression ? 'suppressed' : consentStatus(emailConsent);
  const sms = consentStatus(mapped.sms_status);
  const warnings: string[] = [];
  if (!status) warnings.push('Unknown Klaviyo email consent. Kept non-subscribed.');
  if (!suppression && !emailConsent.trim()) warnings.push('Klaviyo email consent is blank. Kept non-subscribed.');
  if (sms === 'subscribed') warnings.push('Klaviyo SMS subscription held. The export lacks independent original SMS confirmation and scope.');
  if (!sms) warnings.push('Unknown Klaviyo SMS consent. Kept non-subscribed.');
  const email = klaviyoIdentity(mapped.email, canonicalEmail, 'email address', warnings);
  const phone = klaviyoIdentity(mapped.phone, canonicalPhone, 'phone number', warnings);
  if (!phone && sms === 'unsubscribed') warnings.push('Klaviyo SMS opt-out could not be applied without a valid phone number.');
  return {status: status ?? 'non-subscribed', warnings, values: {
    ...mapped,
    email, phone,
    sms_status: phone && sms === 'unsubscribed' ? sms : 'non-subscribed',
    source_status: suppression ? 'suppressed' : emailConsent || 'source-status-missing',
    source_properties_json: JSON.stringify(raw),
  }};
}

const regionNames = new Intl.DisplayNames('en', {type:'region'});
export function klaviyoCountryInScope(country: string, jurisdictions: string[]) {
  return jurisdictions.some(code => /^[A-Z]{2}$/.test(code) && (code === country || regionNames.of(code)?.toUpperCase() === country));
}

/** Keep the profile's names, phone and attributes. The suppression's original
 * fields travel with it, including the source reason and timestamp. */
export function pairKlaviyoSuppressions(rows: NormalizedImportRow[]) {
  const profiles = new Map<string, NormalizedImportRow[]>();
  for (const row of rows) {
    if (row.klaviyo !== 'profile' || !row.email || row.reason) continue;
    const matches = profiles.get(row.email) ?? [];
    matches.push(row);
    profiles.set(row.email, matches);
  }
  for (const row of rows) {
    if (row.klaviyo !== 'suppression' || !row.email || row.reason) continue;
    const matches = profiles.get(row.email);
    if (!matches) continue;
    for (const profile of matches) {
      profile.status = 'suppressed';
      delete profile.incumbent;
      profile.klaviyoSuppressionFacts ??= [];
      profile.klaviyoSuppressionFacts.push({file: row.file, row: row.row, fields: JSON.parse(row.values.source_properties_json)});
    }
    row.klaviyo = 'paired-suppression';
  }
}
