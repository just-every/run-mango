import {propertyDefinitions,propertyFields,propertyPersonalisation} from './properties/read';
import { readContactRfm } from '@/core/features/insights/retention';
import type { EngagementEvent, EngagementKind } from './engagement-score';

const identityScope = `WITH RECURSIVE identities(id) AS (
  SELECT ?1 UNION SELECT m.merged_contact_id FROM contact_merges m JOIN identities i ON m.survivor_contact_id=i.id
)`;
const person = 'IN (SELECT id FROM identities)';
const eventWindow = (column:string) => `${column}>?2 AND ${column}<=?3`;
const orderTime = 'COALESCE(o.purchased_at,s.occurred_at)';
const engagementQueries:Record<EngagementKind,string> = {
  click: `SELECT 'click:'||c.id id,'click' kind,'First-party link tracking' source,c.occurred_at occurredAt
    FROM recipient_steps r JOIN link_click_facts c ON c.recipient_step_id=r.id
    WHERE r.contact_id ${person} AND c.automated=0 AND ${eventWindow('c.occurred_at')}
    UNION ALL
    SELECT 'import:'||f.id,'click','Imported email activity',f.occurred_at
    FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id
    WHERE f.contact_id ${person} AND f.kind='click' AND a.state='applied' AND ${eventWindow('f.occurred_at')}`,
  order: `SELECT 'order:'||s.id id,'order' kind,s.provider source,${orderTime} occurredAt
    FROM source_records s LEFT JOIN commerce_orders o ON o.source_record_id=s.id
    WHERE s.contact_id ${person} AND s.source_type='order' AND json_extract(s.payload,'$.test') IS NOT 1
      AND ${eventWindow(orderTime)}`,
  form: `SELECT 'form:'||id id,'form' kind,capture_method source,occurred_at occurredAt
    FROM consent_evidence WHERE contact_id ${person} AND capture_method IN ('hosted-signup-form','embedded-signup-form','kiosk')
      AND ${eventWindow('occurred_at')}`,
  reply: `SELECT 'sms-inbound:'||id id,'reply' kind,'Signed SMS inbound receipt' source,occurred_at occurredAt
    FROM sms_inbound_receipts WHERE contact_id ${person} AND action<>'opt-out' AND ${eventWindow('occurred_at')}`,
  visit: `SELECT 'visit:'||id id,'visit' kind,provider source,occurred_at occurredAt
    FROM source_records WHERE contact_id ${person} AND source_type='browsing-event'
      AND json_extract(payload,'$.observation') IN ('product_viewed','page_viewed','viewed_product','active_on_site')
      AND ${eventWindow('occurred_at')}`,
};

/** Real local facts shared by the rule resolver, with no provider inference. */
export function createSegmentFacts(db:D1Database) {
  const engagementStatement = (contactId:string,kinds:EngagementKind[],after:number,now:Date,select:string) =>
    db.prepare(`${identityScope}, events AS (${kinds.map(kind=>engagementQueries[kind]).join(' UNION ALL ')}) ${select}`)
      .bind(contactId,after,now.getTime());
  return {
    async propertyPersonalisation(contactId:string){if(!(await propertyDefinitions(db)).length)return {};const profile=await this.segmentProfile(contactId);return propertyPersonalisation(profile.definitions,profile.fields);},
    segmentPropertyDefinitions:()=>propertyDefinitions(db),
    segmentRfm:(now:Date)=>readContactRfm(db,now),
    async segmentEngagementEvents(contactId:string,kinds:EngagementKind[],after:number,now:Date) {
      if (!kinds.length) return [];
      const events=await engagementStatement(contactId,kinds,after,now,'SELECT * FROM events ORDER BY occurredAt DESC,id').all<EngagementEvent>();
      return events.results;
    },
    async segmentEngagementCounts(contactId:string,kinds:EngagementKind[],after:number,now:Date) {
      if (!kinds.length) return [];
      const counts=await engagementStatement(contactId,kinds,after,now,'SELECT kind, COUNT(*) count FROM events GROUP BY kind')
        .all<{kind:EngagementKind;count:number}>();
      return counts.results;
    },
    async segmentProfile(contactId:string) {
      const row=await db.prepare('SELECT fields_json fields,tags_json tags FROM integration_contact_profiles WHERE contact_id=?').bind(contactId).first<{fields:string;tags:string}>();
      const imported=(await db.prepare("SELECT detail FROM contact_history WHERE contact_id=? AND kind='incumbent-profile' ORDER BY occurred_at,id").bind(contactId).all<{detail:string}>()).results;
      const fields:Record<string,unknown>=Object.create(null),tags=new Set<string>();
      for(const record of imported){const profile=JSON.parse(record.detail);Object.assign(fields,profile.fields,{importedTopics:profile.topics});for(const topic of profile.topics)fields['imported-topic:'+topic]=true;for(const tag of profile.tags)tags.add(tag);}
      const history=(await db.prepare("SELECT detail FROM contact_history WHERE contact_id=? AND kind='property-change' ORDER BY occurred_at,id").bind(contactId).all<{detail:string}>()).results;
      if(row){Object.assign(fields,JSON.parse(row.fields));for(const tag of JSON.parse(row.tags))tags.add(tag);}
      const overrides=(await db.prepare('SELECT tag,present FROM contact_tag_overrides WHERE contact_id=?').bind(contactId).all<{tag:string;present:number}>()).results;
      for(const change of overrides){if(change.present)tags.add(change.tag);else tags.delete(change.tag);}
      const values=propertyFields(fields,history);
      return {fields:values,tags:[...tags].sort(),definitions:await propertyDefinitions(db)};
    },
    async segmentClicked(contactId:string,channel:'email'|'sms',from:Date,now:Date) {
      const native=await db.prepare(`SELECT 1 FROM link_click_facts c JOIN recipient_steps r ON r.id=c.recipient_step_id
        WHERE r.contact_id=? AND r.channel=? AND c.automated=0 AND c.occurred_at>=? AND c.occurred_at<=? LIMIT 1`).bind(contactId,channel,from.getTime(),now.getTime()).first();
      if(native)return true;
      if(channel!=='email')return false;
      return Boolean(await db.prepare(`SELECT 1 FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id
        WHERE f.contact_id=? AND f.kind='click' AND a.state='applied' AND f.occurred_at>=? AND f.occurred_at<=? LIMIT 1`).bind(contactId,from.getTime(),now.getTime()).first());
    },
    async segmentPaid(contactId:string) {
      return Boolean(await db.prepare("SELECT 1 FROM paid_subscriptions WHERE contact_id=? AND state='active' LIMIT 1").bind(contactId).first());
    },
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
