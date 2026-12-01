import {readTypedProperty} from './properties/read';
import type { Platform } from '@/core/shared/platform';
import { createSegmentEvaluator } from './segment-evaluation';
import { savedSegmentColumns, type SavedSegment } from './segments';

export type ContactProfile = {
  properties: Record<string, unknown>; tags: string[]; definitions: import('./properties/types').PropertyDefinition[]; propertyErrors:Record<string,string>;
  mergedIdentities: Array<{id:string;occurredAt:number}>;
  segments: Array<{id:string;name:string;state:'member'|'unavailable'}>;
};

/** Uses the audience editor's matcher. Membership never grants sending authority. */
export async function readContactProfile(platform:Platform, contactId:string):Promise<ContactProfile> {
  const db = platform.database.$client;
  const evaluator = createSegmentEvaluator(platform, new Date());
  const { repository } = evaluator;
  const [contact, profile, merged, saved]=await Promise.all([
    repository.getContact(contactId), repository.segmentProfile(contactId),
    db.prepare(`WITH RECURSIVE identities(id) AS (SELECT ? UNION SELECT m.merged_contact_id FROM contact_merges m JOIN identities i ON m.survivor_contact_id=i.id)
      SELECT merged_contact_id id,occurred_at occurredAt FROM contact_merges WHERE survivor_contact_id IN (SELECT id FROM identities) ORDER BY occurred_at DESC,id`).bind(contactId).all<{id:string;occurredAt:number}>(),
    db.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments ORDER BY name,id`).all<SavedSegment>(),
  ]);
  const segments:ContactProfile['segments']=[];
  if (contact) for (const { id, name, ...rules } of saved.results) {
    const evaluation = await evaluator.prepare(rules);
    if (evaluation.status === 'unavailable') segments.push({ id, name, state: 'unavailable' });
    else if (await evaluation.matches(contact)) segments.push({ id, name, state: 'member' });
  }
  const propertyErrors=Object.fromEntries(profile.definitions.flatMap(d=>{const read=readTypedProperty(d,profile.fields);return read.error?[[d.key,read.error]]:[];}));
  return {definitions:profile.definitions,propertyErrors,properties:profile.fields,tags:profile.tags,mergedIdentities:merged.results,segments};
}
