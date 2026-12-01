import type {Database} from '@/core/platform/db/client';
import {bestsellerDays,catalogGridLimit,type CatalogReference} from './catalog-blocks';

/** Rank products by recorded units, and use each product's highest-selling variant. */
export async function bestsellerReferences(database:Database,now:Date) {
  const end=now.getTime(), start=end-bestsellerDays*86_400_000;
  const result=await database.$client.prepare(`WITH variant_sales AS (
    SELECT json_extract(line.value,'$.productId') productId,
      json_extract(line.value,'$.variantId') variantId,
      SUM(json_extract(line.value,'$.currentQuantity')) units
    FROM source_records s JOIN commerce_orders o ON o.source_record_id=s.id
    JOIN json_each(s.payload,'$.lines') line
    WHERE s.provider='shopify' AND s.source_type='order' AND s.occurred_at BETWEEN ? AND ?
      AND o.qualifying=1 AND o.cancelled_at IS NULL AND o.financial_status<>'REFUNDED'
      AND json_extract(line.value,'$.productId') IS NOT NULL
      AND json_extract(line.value,'$.variantId') IS NOT NULL
      AND json_type(line.value,'$.currentQuantity')='integer'
      AND json_extract(line.value,'$.currentQuantity')>0
    GROUP BY productId,variantId
  ), product_sales AS (
    SELECT productId,variantId,SUM(units) OVER(PARTITION BY productId) productUnits,
      ROW_NUMBER() OVER(PARTITION BY productId ORDER BY units DESC,variantId) variantRank
    FROM variant_sales
  ) SELECT productId,variantId FROM product_sales WHERE variantRank=1
    ORDER BY productUnits DESC,productId LIMIT ?`).bind(start,end,catalogGridLimit).all<CatalogReference>();
  return result.results;
}
