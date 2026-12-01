import {createMembershipReader} from './saved-membership';
import {readTypedProperty} from './properties/read';
import type { Platform } from '@/core/shared/platform';
import { createAudienceRepository } from './repository';
import type { ContactPredictions } from '@/core/features/insights/retention/prediction-fields';

export type ContactProfile = {
  properties: Record<string, unknown>; tags: string[]; definitions: import('./properties/types').PropertyDefinition[]; propertyErrors:Record<string,string>;
  predictions?: ContactPredictions;
  mergedIdentities: Array<{id:string;occurredAt:number}>;
  segments: Array<{id:string;name:string;state:'member'|'unavailable'}>;
};

/** Uses the audience editor's matcher. Membership never grants sending authority. */
export async function readContactProfile(platform: Platform, contactId: string, includePredictions = false): Promise<ContactProfile> {
  const db = platform.database.$client, repository = createAudienceRepository(platform.database);
  const membership = createMembershipReader(platform, repository);
  const [contact, profile, merged, saved]=await Promise.all([
    repository.getContact(contactId), repository.segmentProfile(contactId),
    db.prepare(`WITH RECURSIVE identities(id) AS (SELECT ? UNION SELECT m.merged_contact_id FROM contact_merges m JOIN identities i ON m.survivor_contact_id=i.id)
      SELECT merged_contact_id id,occurred_at occurredAt FROM contact_merges WHERE survivor_contact_id IN (SELECT id FROM identities) ORDER BY occurred_at DESC,id`).bind(contactId).all<{id:string;occurredAt:number}>(),
    db.prepare('SELECT id,name,inclusion_rule_json inclusion,exclusion_rules_json exclusions FROM audience_segments ORDER BY name,id').all<{id:string;name:string;inclusion:string;exclusions:string}>(),
  ]);
  const segments:ContactProfile['segments']=[];
  if(contact)for(const segment of saved.results) {
    const rule = await membership.prepare(segment, profile.definitions);
    if (rule.unavailable !== undefined)
      segments.push({id:segment.id,name:segment.name,state:'unavailable'});
    else if (await rule.matches(contact))
      segments.push({id:segment.id,name:segment.name,state:'member'});
  }
  const propertyErrors=Object.fromEntries(profile.definitions.flatMap(d=>{const read=readTypedProperty(d,profile.fields);return read.error?[[d.key,read.error]]:[];}));
  let predictions: ContactPredictions | undefined;
  if (includePredictions) {
    const forecast = await membership.predictions();
    if (forecast.status === 'not-enough-history') predictions = forecast;
    else {
      const values = forecast.values.get(contactId);
      predictions = values ? {status: 'available', values, evidence: forecast.evidence} : {status: 'no-orders'};
    }
  }
  return {predictions,definitions:profile.definitions,propertyErrors,properties:profile.fields,tags:profile.tags,mergedIdentities:merged.results,segments};
}
