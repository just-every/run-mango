import {isHeldOut, utcDayMs} from '@/core/features/audience/global-holdout';
import type {OverviewPeriod} from './overview-period';

type RevenueRow = {
  id: number;
  seed: string;
  percentage: number;
  from: number;
  until: number;
  contactId: string | null;
  netMinor: number;
};

function cohortResult(count: number, netMinor: bigint) {
  const divisor = BigInt(count);
  return {
    contacts: count,
    netRevenueUsdMinor: netMinor.toString(),
    revenuePerContactUsdMinor: count ? ((netMinor + divisor / 2n) / divisor).toString() : null,
  };
}

export async function holdoutReport(db: D1Database, period: OverviewPeriod, now = new Date()) {
  const from = Date.parse(`${period.from}T00:00:00Z`);
  const until = Math.min(Date.parse(`${period.to}T00:00:00Z`) + utcDayMs, now.getTime());
  if (until <= from) return [];
  // Use the same paid-order and refund projection as the retention report.
  // Keep the left joins so subscribers with no qualifying purchases still count.
  const {results} = await db.prepare(`WITH windows AS (
    SELECT id, seed, percentage, MAX(started_at, ?1) AS from_at, MIN(ends_at, ?2) AS until_at
    FROM global_holdouts WHERE started_at < ?2 AND ends_at > ?1 AND ends_at > started_at
  )
  SELECT h.id, h.seed, h.percentage, h.from_at AS "from", h.until_at AS until,
    c.contact_id AS contactId, COALESCE(o.gross_amount_minor - a.reversed_minor, 0) AS netMinor
  FROM windows h
  LEFT JOIN global_holdout_contacts c ON c.holdout_id = h.id
  LEFT JOIN commerce_orders o ON o.contact_id = c.contact_id AND o.currency = 'USD'
    AND o.qualifying = 1 AND o.cancelled_at IS NULL AND o.financial_status <> 'VOIDED'
    AND o.purchased_at >= h.from_at AND o.purchased_at < h.until_at
  LEFT JOIN commerce_order_amounts a ON a.provider_order_id = o.provider_order_id
  ORDER BY h.id DESC`).bind(from, until).all<RevenueRow>();

  const windows = new Map<number, {window: RevenueRow; contacts: Map<string, bigint>}>();
  for (const row of results) {
    let entry = windows.get(row.id);
    if (!entry) {
      entry = {window: row, contacts: new Map()};
      windows.set(row.id, entry);
    }
    if (row.contactId !== null) {
      entry.contacts.set(row.contactId, (entry.contacts.get(row.contactId) ?? 0n) + BigInt(row.netMinor));
    }
  }
  const report = [];
  for (const {window, contacts} of windows.values()) {
    let heldOutCount = 0, heldOutNet = 0n, eligibleNet = 0n;
    for (const [contactId, net] of contacts) {
      if (await isHeldOut(window, contactId)) {
        heldOutCount++;
        heldOutNet += net;
      } else {
        eligibleNet += net;
      }
    }
    report.push({
      from: new Date(window.from).toISOString(),
      until: new Date(window.until).toISOString(),
      percentage: window.percentage,
      heldOut: cohortResult(heldOutCount, heldOutNet),
      marketingEligible: cohortResult(contacts.size - heldOutCount, eligibleNet),
    });
  }
  return report;
}
