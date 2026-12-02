import type { NormalizedImportRow } from '../audience/import-normalize';
import type { ImportFile } from '../audience/import-types';

export const klaviyoProfiles = 'klaviyo-profiles';
export const klaviyoSuppressions = 'klaviyo-suppressions';

const column = (name: string) => name.trim().toLowerCase().replace(/[\s_-]+/g, '');
const consent = 'emailmarketingconsent';

export function checkKlaviyoHeaders(file: ImportFile, headers: string[], files: ImportFile[]) {
  if (![klaviyoProfiles,klaviyoSuppressions,'klaviyo'].includes(file.preset)) return;
  const fields = new Set(headers.map(column));
  if (file.preset==='klaviyo') {
    if (fields.has(consent)) throw new Error('Use the Klaviyo profiles preset for a CSV with Email Marketing Consent.');
    return;
  }
  if (!fields.has('email') && !fields.has('emailaddress')) throw new Error('A Klaviyo export requires an Email column.');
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

export function klaviyoCsvRow(preset: string, raw: Record<string, string>, mapped: Record<string, string>) {
  const fields = Object.fromEntries(Object.entries(raw).map(([name, value]) => [column(name), value]));
  const suppression = preset === klaviyoSuppressions;
  const emailConsent = fields[consent] ?? '';
  const status = suppression ? 'suppressed' : consentStatus(emailConsent);
  const smsConsent = fields.smsmarketingconsent ?? '';
  const sms = consentStatus(smsConsent);
  const warnings: string[] = [];
  if (!status) warnings.push('Unknown Klaviyo email consent. Kept non-subscribed.');
  if (!suppression && !emailConsent.trim()) warnings.push('Klaviyo email consent is blank. Kept non-subscribed.');
  if (sms === 'subscribed') warnings.push('Klaviyo SMS subscription held. The export lacks independent original SMS confirmation and scope.');
  if (!sms) warnings.push('Unknown Klaviyo SMS consent. Kept non-subscribed.');
  if (!suppression && fields.phonenumber?.trim() && !mapped.phone) warnings.push('Klaviyo phone is retained as a source field. It was not mapped as a phone identity.');
  return {status: status ?? 'non-subscribed', warnings, values: {
    ...mapped,
    email: fields.email ?? fields.emailaddress ?? '',
    occurred_at: suppression ? '' : fields.emailmarketingconsenttimestamp ?? '',
    confirmed_at: '',
    last_changed: '',
    sms_status: sms === 'unsubscribed' ? sms : 'non-subscribed',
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
