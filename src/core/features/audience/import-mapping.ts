import { defaultMapping } from './import-types';
import { klaviyoConsentFields, klaviyoListColumns, klaviyoListPreset } from '../move-in/klaviyo-list';
import { isSelectionCsv } from './selection-csv';

function headerKey(value: string) {
  return value.trim().toLowerCase().replace(/[_\s]+/g, '');
}

/** Resolve aliases to the original header spelling; explicit choices, including
 * Do not map, take precedence. Record creation dates are never consent aliases. */
export function resolveHeaderMapping(headers: string[], selected: Record<string, string> = {}, preset?: string) {
  const properties = exportedPropertyColumns(headers);
  return Object.fromEntries([...new Set([...Object.keys(defaultMapping), ...Object.keys(properties), ...Object.keys(selected)])].map(field => {
    const klaviyoAliases = preset === klaviyoListPreset ? klaviyoListColumns[field] ?? [] : [];
    const candidates = preset === klaviyoListPreset && klaviyoConsentFields.has(field) ? klaviyoAliases
      : Object.hasOwn(selected, field) ? [selected[field]] : [...klaviyoAliases, ...(field === 'display_name' && isSelectionCsv(headers) ? ['Name'] : defaultMapping[field] ?? [properties[field]])];
    const header = candidates.map(alias => {
      if (!alias) return '';
      return headers.find(value => value.trim().toLowerCase() === alias.trim().toLowerCase())
        ?? headers.find(value => headerKey(value) === headerKey(alias));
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
