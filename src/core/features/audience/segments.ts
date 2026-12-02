import {propertyDefinitions} from './properties/read';
import {propertyRuleIssue} from './properties/rule-validation';
import { Hono } from 'hono';
import { ulid } from '@/core/shared/ids';
import { z } from 'zod';
import { readJson, readParams } from '@/core/api/input';
import type { AuthVariables } from '@/core/features/auth/routes';
import { completeInclusionRuleSchema, completeExclusionRuleSchema, flattenPredicates, maxAudienceRuleJson } from '@/core/features/lifecycle/rules';
import { audienceRuleFields } from '@/core/features/campaigns/audience-rule-labels';
import { campaignActivityLinks, campaignActivityOptions, unavailableCampaignActivity } from './campaign-activity-facts';
import { normalizeCampaignActivityRules } from './campaign-activity-rules';
import type { Platform } from '@/core/shared/platform';
import { createSegmentEvaluator } from './segment-evaluation';

const bodySchema = z.object({name:z.string().trim().min(1).max(160),
  inclusionRuleJson:z.string().max(maxAudienceRuleJson),exclusionRulesJson:z.string().max(maxAudienceRuleJson),
}).superRefine((value, context) => {
  try {
    const inclusion=completeInclusionRuleSchema.parse(JSON.parse(value.inclusionRuleJson));
    const exclusions=z.array(completeExclusionRuleSchema).max(50).parse(JSON.parse(value.exclusionRulesJson));
    if ([...flattenPredicates(inclusion),...exclusions.map(rule=>rule.predicate)].some(predicate=>!audienceRuleFields.some(([source,field])=>source===predicate.sourceType&&field===predicate.field))) throw new Error('Use a field available in the audience editor.');
  } catch { context.addIssue({code:'custom',message:'Complete the structured audience conditions using fields available in the editor.'}); }
});
const identifier=z.object({id:z.string().min(1).max(160)});
export type SavedSegment={id:string;name:string;inclusionRuleJson:string;exclusionRulesJson:string;createdAt:number;updatedAt:number};
export const savedSegmentColumns='id,name,inclusion_rule_json AS inclusionRuleJson,exclusion_rules_json AS exclusionRulesJson,created_at AS createdAt,updated_at AS updatedAt';
const memberQuery = z.object({ offset: z.coerce.number().int().min(0).default(0) });
const segmentMemberPageSize = 25;
export type SegmentMemberPage =
  | { status: 'available'; total: number; members: Array<{ id: string; displayName: string; email: string | null }>;
      previousOffset: number | null; nextOffset: number | null }
  | { status: 'unavailable'; total: null; detail: string };

export async function readSavedSegmentMembers(platform: Platform, id: string) {
  const segment = await platform.database.$client.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments WHERE id=?`).bind(id).first<SavedSegment>();
  if (!segment) return { status: 'not_found' as const };
  const evaluation = await createSegmentEvaluator(platform, new Date()).prepare(segment);
  if (evaluation.status === 'unavailable') return evaluation;
  return { status: 'available' as const, members: await evaluation.members() };
}

async function prepareSegment(db: D1Database, value: z.infer<typeof bodySchema>, now: Date) {
  const inclusion = completeInclusionRuleSchema.parse(JSON.parse(value.inclusionRuleJson));
  const exclusions = z.array(completeExclusionRuleSchema).parse(JSON.parse(value.exclusionRulesJson));
  const issue = propertyRuleIssue(await propertyDefinitions(db), inclusion, exclusions);
  if (issue) return { issue };
  const activity = await normalizeCampaignActivityRules(db, value, now);
  if (activity.unavailable) return { issue: { error: 'campaign_activity_unavailable', detail: unavailableCampaignActivity } };
  return { value: { ...value, ...activity.rules } };
}

export function createSegmentRoutes(platform: Platform) {
  const database = platform.database.$client;
  const routes=new Hono<{Variables:AuthVariables}>();
  routes.get('/audience/campaign-activity', async context =>
    context.json({campaigns: await campaignActivityOptions(database, new Date())}));
  routes.get('/audience/campaign-activity/:id/links', async context => {
    const params = readParams(context, identifier);
    if ('error' in params) return params.error;
    const {id} = params.data;
    return context.json({campaignId: id, links: await campaignActivityLinks(database, id, new Date())});
  });
  routes.get('/audience/segments',async context=>context.json({segments:(await database.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments ORDER BY name,id`).all<SavedSegment>()).results}));
  routes.get('/audience/segments/:id/members', async context => {
    const params = readParams(context, identifier);
    if ('error' in params) return params.error;
    const query = memberQuery.safeParse(context.req.query());
    if (!query.success) return context.json({ error: 'invalid_request' }, 400);
    const { offset } = query.data;
    const result = await readSavedSegmentMembers(platform, params.data.id);
    if (result.status === 'not_found') return context.json({ error: 'not_found' }, 404);
    if (result.status === 'unavailable') return context.json<SegmentMemberPage>({ ...result, total: null });
    const members = result.members.slice(offset, offset + segmentMemberPageSize).map(({ id, displayName, email }) => ({ id, displayName, email }));
    return context.json<SegmentMemberPage>({
      status: 'available', total: result.members.length, members,
      previousOffset: offset > 0 ? Math.max(0, offset - segmentMemberPageSize) : null,
      nextOffset: offset + segmentMemberPageSize < result.members.length ? offset + segmentMemberPageSize : null,
    });
  });
  routes.post('/audience/segments',async context=>{
    const body=await readJson(context,bodySchema);if('error' in body)return body.error;
    const id=ulid(),now=Date.now();
    const { value, issue } = await prepareSegment(database, body.data, new Date(now));
    if (issue) return context.json(issue, 400);
    await database.prepare('INSERT INTO audience_segments (id,name,inclusion_rule_json,exclusion_rules_json,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?)').bind(id,value.name,value.inclusionRuleJson,value.exclusionRulesJson,context.get('operator').id,now,now).run();
    return context.json({segment:{id,...value,createdAt:now,updatedAt:now}},201);
  });
  routes.put('/audience/segments/:id',async context=>{
    const params=readParams(context,identifier);if('error'in params)return params.error;
    const body=await readJson(context,bodySchema);if('error'in body)return body.error;
    const now=Date.now();
    const { value, issue } = await prepareSegment(database, body.data, new Date(now));
    if (issue) return context.json(issue, 400);
    const result=await database.prepare('UPDATE audience_segments SET name=?,inclusion_rule_json=?,exclusion_rules_json=?,updated_at=? WHERE id=?').bind(value.name,value.inclusionRuleJson,value.exclusionRulesJson,now,params.data.id).run();
    if(!result.meta.changes)return context.json({error:'not_found'},404);
    return context.json({segment:await database.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments WHERE id=?`).bind(params.data.id).first<SavedSegment>()});
  });
  routes.delete('/audience/segments/:id',async context=>{
    const params=readParams(context,identifier);if('error'in params)return params.error;
    const id=params.data.id,now=Date.now(),audit=ulid();
    const result=await database.batch([
      database.prepare("INSERT INTO lifecycle_audit_entries (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at) SELECT ?,?,'audience-segment',id,'segment.deleted','operator',?,'{}',?,? FROM audience_segments WHERE id=?").bind(audit,audit,context.get('operator').id,now,now,id),
      database.prepare('DELETE FROM audience_segments WHERE id=?').bind(id),
    ]);
    return result[1].meta.changes?context.json({kind:'deleted'}):context.json({error:'not_found'},404);
  });
  return routes;
}
