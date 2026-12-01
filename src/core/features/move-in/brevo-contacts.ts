import { csvRows } from '../audience/csv';

// Brevo's Email campaigns subscriptions filter supplies the state for each
// export. A blocklist may contain opt-outs, complaints or hard bounces.
export const brevoPresets = {
  'brevo-subscribed': 'subscribed',
  'brevo-blocklisted': 'suppressed',
} as const;
export const brevoSourceNames: Record<keyof typeof brevoPresets, string> = {
  'brevo-subscribed': 'Brevo (filtered to Subscribed)',
  'brevo-blocklisted': 'Brevo (filtered to Blocklisted)',
};

export function isBrevoPreset(preset: string): preset is keyof typeof brevoPresets {
  return Object.hasOwn(brevoPresets, preset);
}

function brevoCsvSeparator(csv: string): ',' | ';' {
  let quoted = false;
  for (const character of csv) {
    if (character === '"') quoted = !quoted;
    else if (!quoted) {
      if (character === ',' || character === ';') return character;
      if (character === '\n' || character === '\r') break;
    }
  }
  return ',';
}

export const brevoRowError = Symbol('Brevo CSV row error');

export function readBrevoCsv(csv: string) {
  const [headers = [], ...rows] = csvRows(csv, brevoCsvSeparator(csv), true);
  const keys = headers.map(header => header.trim().toLowerCase());
  if (!keys.includes('email')) throw new Error('Brevo exports must include the EMAIL column.');
  if (keys.some(key => !key) || new Set(keys).size !== keys.length) {
    throw new Error('Brevo exports must have distinct, nonempty column names.');
  }
  return { headers, rows: rows.map((fields): Record<string, string> & { [brevoRowError]?: string } =>
    fields.length !== headers.length
      ? { [brevoRowError]: 'CSV row does not have the same number of fields as the header.' }
      : Object.fromEntries(keys.map((key, index) => [key, fields[index]])),
  ) };
}

export function brevoColumnCanMap(field: string) {
  return ['first_name', 'last_name', 'country'].includes(field) || field.startsWith('property:');
}

const campaignStatusKeys = new Set([
  'emailcampaignsubscription', 'emailcampaignsubscriptions', 'emailcampaignstatus',
  'emailcampaignssubscription', 'emailcampaignssubscriptions', 'emailcampaignsstatus', 'emailmarketingstatus',
]);
const blocklistedValues = new Set(['blocklisted', 'blacklisted', 'blocked', 'suppressed', 'hard bounce', 'complained']);
const negativeValues = new Set(['false', 'no', '0']);
const affirmativeValues = new Set(['true', 'yes', '1']);

export function brevoContactRow(preset: keyof typeof brevoPresets, raw: Record<string, string>, mapped: Record<string, string>) {
  if (!raw.email?.trim()) throw new Error('An address in the Brevo EMAIL column is required.');

  // The filter supplies the default status. Optional exported restrictions always win.
  let blocked = preset === 'brevo-blocklisted';
  let unsubscribed = false;
  let unknown = false;
  let nonSubscribed = false;
  for (const [header, cell] of Object.entries(raw)) {
    const key = header.replace(/[\s_-]+/g, '');
    const value = cell.trim().toLowerCase().replace(/[_-]+/g, ' ');
    if (!value) continue;
    if (campaignStatusKeys.has(key)) {
      if (blocklistedValues.has(value)) blocked = true;
      else if (value === 'unsubscribed') unsubscribed = true;
      else if (['non subscribed', 'not subscribed', 'pending'].includes(value)) nonSubscribed = true;
      else if (value !== 'subscribed') unknown = true;
    }
    if (key === 'emailblocklisted' || key === 'emailblacklisted') {
      if (affirmativeValues.has(value)) blocked = true;
      else if (!negativeValues.has(value)) unknown = true;
    }
    if (key === 'optin' && negativeValues.has(value)) nonSubscribed = true;
  }
  const status = blocked ? 'suppressed' : unsubscribed ? 'unsubscribed'
    : nonSubscribed || unknown ? 'non-subscribed' : brevoPresets[preset];

  // Creation and modification dates are retained as attributes. When Brevo
  // holds the consent evidence, Mango can record the attested export time with
  // unknown consent time instead of treating a profile edit as an opt-in.
  return {
    status,
    unknown: unknown && status === 'non-subscribed',
    warnings: [],
    values: {
      ...mapped,
      email: raw.email,
      source_status: blocked ? 'Blocklisted' : status,
      source_properties_json: JSON.stringify(raw),
    },
  };
}
