import { matchesSignupCohort } from './signup-confirmations';
import type { SignupCohort } from './signup-cohort';
import {propertyDefinitions} from './properties/read';
import { readContactRfm } from '@/core/features/insights/retention';
import { createCampaignActivityFacts } from './campaign-activity-facts';

/** Real local facts shared by the rule resolver, with no provider inference. */
export function createSegmentFacts(db:D1Database) {
  return {
    ...createCampaignActivityFacts(db),
    matchesSignupCohort: (scope: SignupCohort, id: string, destination: string) => matchesSignupCohort(db, scope, id, destination),
    segmentPropertyDefinitions:()=>propertyDefinitions(db),
    segmentRfm:(now:Date)=>readContactRfm(db,now),
    async segmentCatalogProduct(productId:string) {
      const row=await db.prepare("SELECT payload FROM source_records WHERE source_type='product' AND provider_source_id=? ORDER BY updated_at DESC LIMIT 1").bind(productId).first<{payload:string}>();
      return row?JSON.parse(row.payload) as Record<string,unknown>:undefined;
    },
    async segmentCatalogCoverage(field:'boughtCollectionId'|'boughtCategory') {
      const path=field==='boughtCollectionId'?'$.collectionIds':'$.category';
      // An attribute the source never recorded is unavailable, never an empty
      // purchase set. A recorded null (an uncategorized product) is a fact.
      const row=await db.prepare(`SELECT COUNT(*) total,SUM(CASE WHEN json_type(payload,?) IS NOT NULL THEN 1 ELSE 0 END) covered
        FROM source_records WHERE source_type='product'`).bind(path).first<{total:number;covered:number|null}>();
      return Boolean(row?.total&&row.covered===row.total);
    },
  };
}
