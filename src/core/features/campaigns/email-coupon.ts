import {parseEmailHtml, type EmailElement} from './email-html-parse';

export const couponAttribute = 'data-mango-coupon';
export const couponFields = [
  ['code', 'Promo code'],
  ['discount', 'Discount'],
  ['expiry', 'Expiry'],
  ['terms', 'Usage terms'],
] as const;
export type CouponFields = Record<typeof couponFields[number][0], string>;

function couponValues(node: EmailElement): CouponFields | undefined {
  if (node.tag !== 'div' || node.attributes.get(couponAttribute) !== 'static') return;
  const rows = node.children.filter(child => child.kind !== 'text' || child.text.trim());
  if (rows.length !== couponFields.length) return;
  const fields: CouponFields = {code: '', discount: '', expiry: '', terms: ''};
  for (const [index, [key, label]] of couponFields.entries()) {
    const row = rows[index];
    if (row.kind !== 'element' || row.tag !== 'p' || row.children.length !== 2) return;
    const [caption, value] = row.children;
    if (caption.kind !== 'text' || caption.text !== `${label}: `) return;
    if (value.kind !== 'element' || value.tag !== (key === 'code' ? 'strong' : 'span')) return;
    for (const child of value.children) {
      if (child.kind === 'text') fields[key] += child.text;
      else if (key === 'terms' && child.kind === 'element' && child.tag === 'br') fields[key] += '\n';
      else return;
    }
  }
  return fields;
}

export function readCouponFields(html: string): CouponFields | undefined {
  const node = parseEmailHtml(html).nodes.find(node => node.kind === 'element');
  return node && couponValues(node);
}

export function couponText(node: EmailElement): string | undefined {
  const fields = couponValues(node);
  return fields && couponFields.map(([key, label]) => `${label}: ${fields[key]}`).join('\n');
}

export function couponIssue(node: EmailElement): string | undefined {
  const fields = couponValues(node);
  if (!fields) return 'Use the block builder to format a static coupon.';
  if (Object.values(fields).some(value => !value.trim())) {
    return 'Complete the coupon’s promo code, discount, expiry and usage terms.';
  }
  if (Object.values(fields).some(value => /\{\{|\}\}/.test(value))) {
    return 'Use fixed text for the coupon’s promo code, discount, expiry and usage terms.';
  }
}
