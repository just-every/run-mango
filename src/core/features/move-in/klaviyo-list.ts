export const klaviyoListPreset = 'klaviyo-list';

export const klaviyoListColumns: Record<string, string[]> = {
  email: ['email', '$email', 'email address'],
  first_name: ['$first_name'],
  last_name: ['$last_name'],
  phone: ['$phone_number'],
  country: ['$country'],
  status: ['email marketing consent', '$email marketing consent'],
  occurred_at: ['email marketing consent timestamp', '$email marketing consent timestamp'],
  capture_method: ['$consent_method'],
  sms_status: ['sms marketing consent', '$sms marketing consent'],
  sms_occurred_at: ['sms marketing consent timestamp', '$sms marketing consent timestamp'],
};

const columnKey = (header: string) => header.replace(/^\$/, '').replace(/[\s_-]/g, '');
const statusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

export function klaviyoListRow(raw: Record<string, string>, mapped: Record<string, string>) {
  const columns = Object.entries(raw);
  const cells = (column: string) => columns.filter(([header]) => columnKey(header) === column).map(([, value]) => value.trim());
  const consent = cells('emailmarketingconsent').filter(Boolean);
  const states = consent.map(statusKey);
  const suppressions = cells('emailsuppressions');
  const unknown = states.some(state => !['subscribed', 'unsubscribed', 'never subscribed'].includes(state));
  const missingSuppressions = !suppressions.length && states.length > 0 && states.every(state => state === 'subscribed');
  // Klaviyo can report Subscribed and a suppression on the same profile.
  const suppressed = suppressions.some(value => value && !/^\[\s*\]$/.test(value));
  let status = 'non-subscribed';
  if (suppressed) status = 'suppressed';
  else if (states.includes('unsubscribed')) status = 'unsubscribed';
  else if (suppressions.length && states.length && states.every(state => state === 'subscribed')) status = 'subscribed';

  const email = cells('email').find(Boolean) ?? cells('emailaddress').find(Boolean) ?? '';
  if (status !== 'non-subscribed' && email.toLowerCase() !== mapped.email.trim().toLowerCase()) {
    throw new Error('Map the exported Email column to apply Klaviyo email consent or restrictions.');
  }
  if (!email) status = 'non-subscribed';

  return {
    status,
    unknown,
    warnings: missingSuppressions ? ['Email Suppressions was not exported. Include that column before importing Klaviyo-held email consent.'] : [],
    values: {
      ...mapped,
      country: cells('country').find(Boolean) ?? mapped.country,
      display_name: '',
      // Email consent comes from the provider's channel fields. Profile dates,
      // custom statuses and manual column mapping cannot supply that evidence.
      occurred_at: cells('emailmarketingconsenttimestamp').find(Boolean) ?? '',
      confirmed_at: '',
      last_changed: '',
      source_status: consent.join('; ') || 'source-status-missing',
      source_properties_json: JSON.stringify(raw),
      source_tags_json: '',
      source_topics_json: '',
    },
  };
}

export function klaviyoCountryMatches(country: string, jurisdictions: string[]) {
  const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
  return jurisdictions.some(code => /^[A-Z]{2}$/.test(code) && regions.of(code)?.toUpperCase() === country);
}
