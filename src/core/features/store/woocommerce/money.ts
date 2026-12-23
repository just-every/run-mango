import {moneyMinor} from '@/core/features/insights/commerce-money';
import type {WooObject} from './normalize';
/** An amount WooCommerce left empty or negative, wrote with more decimals than its currency has, or wrote in a
 * currency nobody knows, is unknown: null, never zero and never rounded. The record itself still counts. */
export function wooMoney(amount: unknown, currency: unknown): {shop: {amount: string; currency: string}} | null {
  try {moneyMinor({amount, currency});} catch {return null;}
  return {shop: {amount: amount as string, currency: currency as string}};
}
/** One unknown refund makes the total unknown. */
export function refundTotal(refunds: WooObject[], currency: string) {
  if (!wooMoney('0', currency) || refunds.some(item => !wooMoney(item.amount, currency))) return null;
  const minor = refunds.reduce((sum, item) => sum + BigInt(moneyMinor({amount: item.amount, currency}).amountMinor), 0n);
  const exponent = new Intl.NumberFormat('en', {style: 'currency', currency}).resolvedOptions().maximumFractionDigits!;
  const scale = 10n ** BigInt(exponent);
  return wooMoney(exponent ? `${minor / scale}.${String(minor % scale).padStart(exponent, '0')}` : String(minor), currency);
}
