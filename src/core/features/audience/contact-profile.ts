import {readTypedProperty} from './properties/read';
import type { Platform } from '@/core/shared/platform';
import { createSegmentEvaluator } from './segment-evaluation';
import { savedSegmentColumns, type SavedSegment } from './segments';

export type ContactProfile = {
  properties: Record<string, unknown>; tags: string[]; definitions: import('./properties/types').PropertyDefinition[]; propertyErrors:Record<string,string>;
  mergedIdentities: Array<{id:string;occurredAt:number}>;
  segments: Array<{id:string;name:string;state:'member'|'unavailable'}>;
  flows: Array<{id:string;name:string;letters:number;gone:number;finished:number;nextAt:number|null}>;
};

/** Every series this person was started in, with how many of its letters left and when the next one is due. A customer
 * flow writes a message only when it falls due, so its letters are counted from the flow. */
const enrolledFlows = `WITH nodes AS (SELECT revision_id,flow_id,position FROM welcome_nodes UNION ALL SELECT revision_id,flow_id,position FROM customer_flow_nodes)
  SELECT n.flow_id id,min(CASE WHEN n.position=1 THEN v.name END) name,(SELECT count(*) FROM nodes a WHERE a.flow_id=n.flow_id) letters,
    count(*) FILTER(WHERE r.transport_disposition IN ('handed-off','accepted','delivered','bounced')) gone,
    count(*) FILTER(WHERE r.transport_disposition='queued')=0 AND (count(*) FILTER(WHERE r.transport_disposition IN ('skipped','bounced','failed'))>0
      OR max(n.position)=(SELECT max(a.position) FROM nodes a WHERE a.flow_id=n.flow_id)
      OR EXISTS(SELECT 1 FROM customer_flow_runs w WHERE w.revision_id=n.flow_id AND w.state='retired')) finished,
    min(CASE WHEN r.transport_disposition='queued' THEN r.scheduled_at END) nextAt
  FROM recipient_steps r JOIN nodes n ON n.revision_id=r.revision_id
  LEFT JOIN campaign_revisions v ON v.id=r.revision_id WHERE r.contact_id=? GROUP BY n.flow_id ORDER BY min(r.created_at) DESC,n.flow_id`;

/** Uses the audience editor's matcher. Membership never grants sending authority. */
export async function readContactProfile(platform:Platform, contactId:string):Promise<ContactProfile> {
  const db = platform.database.$client;
  const evaluator = createSegmentEvaluator(platform, new Date());
  const { repository } = evaluator;
  const [contact, profile, merged, saved, flows]=await Promise.all([
    repository.getContact(contactId), repository.segmentProfile(contactId),
    db.prepare(`WITH RECURSIVE identities(id) AS (SELECT ? UNION SELECT m.merged_contact_id FROM contact_merges m JOIN identities i ON m.survivor_contact_id=i.id)
      SELECT merged_contact_id id,occurred_at occurredAt FROM contact_merges WHERE survivor_contact_id IN (SELECT id FROM identities) ORDER BY occurred_at DESC,id`).bind(contactId).all<{id:string;occurredAt:number}>(),
    db.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments ORDER BY name,id`).all<SavedSegment>(),
    db.prepare(enrolledFlows).bind(contactId).all<ContactProfile['flows'][number]>(),
  ]);
  const segments:ContactProfile['segments']=[];
  if (contact) for (const { id, name, ...rules } of saved.results) {
    const evaluation = await evaluator.prepare(rules);
    if (evaluation.status === 'unavailable') segments.push({ id, name, state: 'unavailable' });
    else if (await evaluation.matches(contact)) segments.push({ id, name, state: 'member' });
  }
  const propertyErrors=Object.fromEntries(profile.definitions.flatMap(d=>{const read=readTypedProperty(d,profile.fields);return read.error?[[d.key,read.error]]:[];}));
  return {definitions:profile.definitions,propertyErrors,properties:profile.fields,tags:profile.tags,mergedIdentities:merged.results,segments,flows:flows.results};
}
