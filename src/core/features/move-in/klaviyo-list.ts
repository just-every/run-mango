import { canonicalEmail, canonicalPhone } from '../audience/identity';

export const klaviyoListPreset = 'klaviyo-list';

export const klaviyoListColumns: Record<string, string[]> = {
  email: ['email', '$email', 'email address'],
  first_name: ['$first_name'],
  last_name: ['$last_name'],
  phone: ['phone number', '$phone_number'],
  country: ['$country'],
  status: ['email marketing consent', '$email marketing consent'],
  occurred_at: ['email marketing consent timestamp', '$email marketing consent timestamp'],
  capture_method: ['$consent_method', 'consent method'],
  sms_status: ['sms marketing consent', '$sms marketing consent'],
  sms_occurred_at: ['sms marketing consent timestamp', '$sms marketing consent timestamp'],
};

export const klaviyoConsentFields = new Set([
  'status', 'occurred_at', 'confirmed_at', 'last_changed', 'capture_method', 'capture_ip', 'confirmation_ip',
  'sms_status', 'sms_occurred_at', 'sms_confirmed_at',
]);

const columnKey = (header: string) => header.replace(/^\$/, '').replace(/[\s_-]/g, '');
const statusKey = (value: string) => value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

function marketingConsent(cells: string[]) {
  const states = cells.filter(Boolean).map(statusKey);
  return {
    subscribed: states.length > 0 && states.every(state => state === 'subscribed'),
    unsubscribed: states.includes('unsubscribed'),
    unknown: states.some(state => !['subscribed', 'unsubscribed', 'never subscribed'].includes(state)),
  };
}

export function klaviyoListRow(raw: Record<string, string>, mapped: Record<string, string>) {
  const columns = Object.entries(raw);
  const cells = (column: string) => columns.filter(([header]) => columnKey(header) === column).map(([, value]) => value.trim());
  const consent = cells('emailmarketingconsent').filter(Boolean);
  const emailConsent = marketingConsent(consent);
  const smsConsent = marketingConsent(cells('smsmarketingconsent'));
  const suppressions = cells('emailsuppressions');
  const warnings: string[] = [];
  // Klaviyo can report Subscribed and a suppression on the same profile.
  const suppressed = suppressions.some(value => value && !/^\[\s*\]$/.test(value));
  let status = 'non-subscribed';
  if (suppressed) status = 'suppressed';
  else if (emailConsent.unsubscribed) status = 'unsubscribed';
  else if (emailConsent.subscribed) {
    if (suppressions.length) status = 'subscribed';
    else warnings.push('Email Suppressions was not exported. Include that column before importing Klaviyo-held email consent.');
  }

  const email = cells('email').find(Boolean) ?? cells('emailaddress').find(Boolean);
  if (status !== 'non-subscribed' && (!email || canonicalEmail(email) !== canonicalEmail(mapped.email))) {
    throw new Error('Map the exported Email column to apply Klaviyo email consent or restrictions.');
  }

  const phone = cells('phonenumber').find(Boolean);
  if (smsConsent.unsubscribed && (!phone || canonicalPhone(phone) !== canonicalPhone(mapped.phone))) {
    throw new Error('Map the exported Phone Number column to apply Klaviyo SMS opt-outs.');
  }
  if (smsConsent.subscribed) warnings.push('Klaviyo exported an SMS subscription without the original collection point and disclosure. SMS stays non-subscribed.');
  if (smsConsent.unknown) warnings.push('Unknown Klaviyo SMS marketing consent state; no SMS consent inferred.');

  return {
    status,
    smsStatus: smsConsent.unsubscribed ? 'unsubscribed' : 'non-subscribed',
    unknown: emailConsent.unknown,
    warnings,
    values: {
      ...mapped,
      country: cells('country').find(Boolean) ?? cells('countrycode').find(Boolean) ?? mapped.country,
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

const regions = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const regionCode = /^[A-Z]{2}$/;

function countryName(country: string) {
  return regionCode.test(country) ? regions.of(country)?.toUpperCase() ?? country : country;
}

export function klaviyoCountryMatches(country: string, scope: string) {
  const source = countryName(country);
  return scope.toUpperCase().split(/[,;]/).some(entry => {
    const jurisdiction = entry.trim();
    const codes = jurisdiction.split(/\s+/);
    return codes.every(code => regionCode.test(code))
      ? codes.some(code => countryName(code) === source)
      : jurisdiction === source;
  });
}
