import {isHeldOut, utcDayMs} from '@/core/features/audience/global-holdout';
import type {OverviewPeriod} from './overview-period';

type Window = {
  id: number;
  seed: string;
  percentage: number;
  startedAt: number;
  from: number;
  until: number;
};

type ContactRevenue = {contactId: string; netMinor: string};
const pageSize = 4096;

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
  const {results: windows} = await db.prepare(`SELECT id, seed, percentage, started_at AS startedAt,
    MAX(started_at, ?1) AS "from", MIN(ends_at, ?2) AS until FROM global_holdouts
    WHERE started_at < ?2 AND ends_at > ?1 AND ends_at > started_at ORDER BY id DESC`)
    .bind(from, until).all<Window>();
  // Page one total per enrolled contact. Keep contacts without orders and omit
  // identities merged after enrolment: their orders can span both cohorts.
  const page = db.prepare(`WITH members AS (
    SELECT c.contact_id FROM global_holdout_contacts c JOIN contacts p ON p.id = c.contact_id
    WHERE c.holdout_id = ?1 AND c.contact_id > ?2 AND p.merge_lock IS NULL
      AND NOT EXISTS (SELECT 1 FROM contact_merges m WHERE m.survivor_contact_id = c.contact_id AND m.occurred_at >= ?3)
    ORDER BY c.contact_id LIMIT ?4
  )
  SELECT c.contact_id AS contactId, CAST(COALESCE(SUM(o.gross_amount_minor - a.reversed_minor), 0) AS TEXT) AS netMinor
  FROM members c
  LEFT JOIN commerce_orders o ON o.contact_id = c.contact_id AND o.currency = 'USD'
    AND o.qualifying = 1 AND o.cancelled_at IS NULL AND o.financial_status <> 'VOIDED'
    AND o.purchased_at >= ?5 AND o.purchased_at < ?6
  LEFT JOIN commerce_order_amounts a ON a.provider_order_id = o.provider_order_id
  GROUP BY c.contact_id ORDER BY c.contact_id`);
  const report = [];
  for (const window of windows) {
    let heldOutCount = 0, eligibleCount = 0, heldOutNet = 0n, eligibleNet = 0n;
    let cursor = '';
    for (;;) {
      const {results} = await page.bind(window.id, cursor, window.startedAt, pageSize, window.from, window.until).all<ContactRevenue>();
      const assignments = await Promise.all(results.map(row => isHeldOut(window, row.contactId)));
      for (const [index, row] of results.entries()) {
        if (assignments[index]) {
          heldOutCount++;
          heldOutNet += BigInt(row.netMinor);
        } else {
          eligibleCount++;
          eligibleNet += BigInt(row.netMinor);
        }
      }
      if (results.length < pageSize) break;
      cursor = results[results.length - 1].contactId;
    }
    report.push({
      from: new Date(window.from).toISOString(),
      until: new Date(window.until).toISOString(),
      percentage: window.percentage,
      heldOut: cohortResult(heldOutCount, heldOutNet),
      marketingEligible: cohortResult(eligibleCount, eligibleNet),
    });
  }
  return report;
}
