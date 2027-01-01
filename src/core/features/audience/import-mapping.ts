import { defaultMapping } from './import-types';
import { klaviyoConsentFields, klaviyoListColumns, klaviyoListPreset } from '../move-in/klaviyo-list';
import { isSelectionCsv } from './selection-csv';
import { plainPreset } from '../move-in/incumbent-policy';

function headerKey(value: string) {
  return value.trim().toLowerCase().replace(/[_\s]+/g, '');
}

// Only the generic subscribed file uses these names. A named export has its own vocabulary.
export const plainScopeColumns = {
  consent_text: ['consent_text', 'email_consent_text', 'consent_wording', 'wording', 'opt_in_text'],
  consent_version: ['consent_version', 'email_consent_version', 'wording_version'],
  brand_or_legal_sender: ['brand_or_legal_sender', 'email_brand', 'brand'],
  message_category: ['message_category', 'email_category', 'category'],
  frequency_disclosure: ['frequency_disclosure', 'disclosed_frequency', 'email_frequency', 'frequency'],
  destination_jurisdiction: ['destination_jurisdiction', 'email_jurisdiction', 'jurisdiction'],
};
const plainMapping: Record<string, readonly string[]> = {
  ...plainScopeColumns,
  status: ['email_consent', 'email_consent_status', 'email_marketing_consent', 'marketing_consent', 'email_opt_in', 'opted_in', 'opt_in',
    'marketing_opt_in', 'email_marketing_opt_in', 'consented', 'consent',
    'opt_in_status', 'email_opt_in_status', 'consent_given', 'permission', 'permission_status', 'consent_status', 'email_permission',
    'subscribed', 'subscription_status', 'subscription_state', 'is_subscribed', 'email_subscribed', 'newsletter_subscribed',
    'accepts_marketing', 'accepts_email_marketing', 'newsletter_opt_in', 'newsletter_consent', 'marketing_permission', 'email_marketing_permission'],
  capture_method: ['method', 'opt_in_method', 'signup_method', 'email_opt_in_method'],
  occurred_at: ['opt_in_at', 'opt_in_date', 'opted_in_at', 'opt_in_timestamp', 'email_opt_in_time', 'consent_date', 'consent_at', 'consent_timestamp', 'email_consent_timestamp', 'subscribed_at'],
  confirmed_at: ['confirmation_timestamp', 'confirmation_time'],
};

/** A header by its letters and digits alone, so "Opt-in?" reads as opt_in does. */
export const plainKey = (header: string) => header.toLowerCase().replace(/[^a-z0-9]/g, '');
const plainStatuses = new Set([...plainMapping.status, ...defaultMapping.status].map(plainKey));
export const isPlainStatusHeader = (header: string) => plainStatuses.has(plainKey(header));
const scopeKeys = new Map(Object.entries(plainScopeColumns).flatMap(([field, aliases]) => aliases.map(alias => [plainKey(alias), field] as const)));
export const plainScopeHeader = (header: string) => scopeKeys.get(plainKey(header));

/** Resolve aliases to the original header spelling; explicit choices, including
 * Do not map, take precedence. Record creation dates are never consent aliases. */
export function resolveHeaderMapping(headers: string[], selected: Record<string, string> = {}, preset?: string) {
  const properties = exportedPropertyColumns(headers);
  const plain = preset === plainPreset;
  return Object.fromEntries([...new Set([...Object.keys(defaultMapping), ...(plain ? Object.keys(plainScopeColumns) : []), ...Object.keys(properties), ...Object.keys(selected)])].map(field => {
    const klaviyoAliases = preset === klaviyoListPreset ? klaviyoListColumns[field] ?? [] : [];
    const candidates = preset === klaviyoListPreset && klaviyoConsentFields.has(field) ? klaviyoAliases
      : Object.hasOwn(selected, field) ? [selected[field]] : [...klaviyoAliases, ...(field === 'display_name' && isSelectionCsv(headers) ? ['Name'] : defaultMapping[field] ?? [properties[field]]),
        ...(plain && Object.hasOwn(plainMapping, field) ? plainMapping[field] : [])];
    const header = candidates.map(alias => {
      if (!alias) return '';
      return headers.find(value => value.trim().toLowerCase() === alias.trim().toLowerCase())
        ?? headers.find(value => headerKey(value) === headerKey(alias))
        ?? (plain && Object.hasOwn(plainMapping, field) ? headers.find(value => plainKey(value) === plainKey(alias)) : undefined);
    }).find(Boolean);
    return [field, header || ''];
  }));
}

export function exportedPropertyColumns(headers: string[]) {
  return Object.fromEntries(headers.flatMap(header => {
    const match = /^property:\s*([a-z][a-z0-9_]{0,99})$/i.exec(header.trim());
    return match ? [['property:' + match[1].toLowerCase(), header]] : [];
  }));
}

export function isStatusHeader(header: string) {
  // Keep the historical subscription-status restriction, but never suggest an
  // ambiguous (possibly SMS) column as the email marketing field.
  return [...defaultMapping.status, 'subscription status'].some(alias => headerKey(alias) === headerKey(header));
}

export function isSmsStatusHeader(header: string) {
  return defaultMapping.sms_status.some(alias => headerKey(alias) === headerKey(header));
}
