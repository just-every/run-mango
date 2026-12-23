import { signupCohortAddresses } from './signup-confirmations';
import type { SignupCohort } from './signup-cohort';
import {propertyDefinitions,propertyFields,propertyPersonalisation} from './properties/read';
import { readContactRfm } from '@/core/features/insights/retention';
import { createCampaignActivityFacts } from './campaign-activity-facts';

export function byContact<T extends {contact_id:string}|{contactId:string|null}>(rows:T[]) {
  const groups=new Map<string,T[]>();
  for(const row of rows) {
    const id='contact_id' in row?row.contact_id:row.contactId!,group=groups.get(id);
    if(group)group.push(row);else groups.set(id,[row]);
  }
  return groups;
}

/** Real local facts shared by the rule resolver, with no provider inference. */
export function createSegmentFacts(db:D1Database) {
  return {
    ...createCampaignActivityFacts(db),
    signupCohortAddresses: (scope: SignupCohort, addresses: [string, string][]) => signupCohortAddresses(db, scope, addresses),
    async matchesSignupCohort(scope: SignupCohort, id: string, destination: string) {return (await this.signupCohortAddresses(scope, [[id, destination]])).has(`${id}:${destination}`);},
    async propertyPersonalisation(contactId:string){if(!(await this.segmentPropertyDefinitions()).length)return {};const profile=await this.segmentProfile(contactId);return propertyPersonalisation(profile.definitions,profile.fields);},
    segmentPropertyDefinitions:()=>propertyDefinitions(db),
    segmentRfm:(now:Date)=>readContactRfm(db,now),
    async segmentProfile(contactId:string) {return (await this.segmentProfilesFor([contactId])).get(contactId)!;},
    async segmentProfilesFor(contactIds:string[]) {
      const ids=JSON.stringify(contactIds),listed='contact_id IN (SELECT value FROM json_each(?))';
      const rows=(await db.prepare(`SELECT contact_id,fields_json fields,tags_json tags FROM integration_contact_profiles WHERE ${listed}`).bind(ids).all<{contact_id:string;fields:string;tags:string}>()).results;
      const recorded=(await db.prepare(`SELECT contact_id,kind,detail FROM contact_history WHERE ${listed} AND kind IN ('incumbent-profile','property-change') ORDER BY occurred_at,id`).bind(ids).all<{contact_id:string;kind:string;detail:string}>()).results;
      const changed=(await db.prepare(`SELECT contact_id,tag,present FROM contact_tag_overrides WHERE ${listed}`).bind(ids).all<{contact_id:string;tag:string;present:number}>()).results;
      const definitions=await this.segmentPropertyDefinitions();
      const profiles=new Map(rows.map(row=>[row.contact_id,row])),histories=byContact(recorded),tagChanges=byContact(changed);
      return new Map(contactIds.map(id=>[id,profile(profiles.get(id),histories.get(id)??[],tagChanges.get(id)??[])]));
      function profile(row:{fields:string;tags:string}|undefined,journal:{kind:string;detail:string}[],overrides:{tag:string;present:number}[]) {
      const imported=journal.filter(entry=>entry.kind==='incumbent-profile'),history=journal.filter(entry=>entry.kind==='property-change');
      const fields:Record<string,unknown>=Object.create(null),tags=new Set<string>();
      for(const record of imported){const profile=JSON.parse(record.detail);Object.assign(fields,profile.fields,{importedTopics:profile.topics});for(const topic of profile.topics)fields['imported-topic:'+topic]=true;for(const tag of profile.tags)tags.add(tag);}
      if(row){Object.assign(fields,JSON.parse(row.fields));for(const tag of JSON.parse(row.tags))tags.add(tag);}
      for(const change of overrides){if(change.present)tags.add(change.tag);else tags.delete(change.tag);}
      const values=propertyFields(fields,history);
      return {fields:values,tags:[...tags].sort(),definitions};
      }
    },
    async segmentClicked(contactId:string,channel:'email'|'sms',from:Date,now:Date) {return (await this.segmentClickedFor([contactId],channel,from,now)).has(contactId);},
    async segmentClickedFor(contactIds:string[],channel:'email'|'sms',from:Date,now:Date) {
      const ids=JSON.stringify(contactIds),clicked=new Set<string>();
      const native=await db.prepare(`SELECT DISTINCT r.contact_id id FROM link_click_facts c JOIN recipient_steps r ON r.id=c.recipient_step_id
        WHERE r.contact_id IN (SELECT value FROM json_each(?)) AND r.channel=? AND c.automated=0 AND c.occurred_at>=? AND c.occurred_at<=?`).bind(ids,channel,from.getTime(),now.getTime()).all<{id:string}>();
      for(const row of native.results)clicked.add(row.id);
      if(channel!=='email')return clicked;
      const imported=await db.prepare(`SELECT DISTINCT f.contact_id id FROM imported_engagement_facts f JOIN move_in_archives a ON a.id=f.archive_id
        WHERE f.contact_id IN (SELECT value FROM json_each(?)) AND f.kind='click' AND a.state='applied' AND f.occurred_at>=? AND f.occurred_at<=?`).bind(ids,from.getTime(),now.getTime()).all<{id:string}>();
      for(const row of imported.results)clicked.add(row.id);
      return clicked;
    },
    async segmentTopicsOff(contactId:string) {return (await this.segmentTopicsOffFor([contactId])).get(contactId)??[];},
    async segmentTopicsOffFor(contactIds:string[]) {
      return byContact((await db.prepare('SELECT contact_id,sender,topic FROM subscriber_topic_opt_outs WHERE contact_id IN (SELECT value FROM json_each(?))').bind(JSON.stringify(contactIds)).all<{contact_id:string;sender:string;topic:string}>()).results);
    },
    async segmentPaid(contactId:string) {return (await this.segmentPaidFor([contactId])).has(contactId);},
    async segmentPaidFor(contactIds:string[]) {
      const rows=await db.prepare("SELECT DISTINCT contact_id id FROM paid_subscriptions WHERE contact_id IN (SELECT value FROM json_each(?)) AND state='active'").bind(JSON.stringify(contactIds)).all<{id:string}>();
      return new Set(rows.results.map(row=>row.id));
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
