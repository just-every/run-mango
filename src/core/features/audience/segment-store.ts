import { propertyDefinitions } from './properties/read';
import { propertyRuleIssue } from './properties/rule-validation';
import { z } from 'zod';
import { completeInclusionRuleSchema, completeExclusionRuleSchema, flattenPredicates, maxAudienceRuleJson } from '@/core/features/lifecycle/rules';
import { audienceRuleFields } from '@/core/features/campaigns/audience-rule-labels';
import { unavailableCampaignActivity } from './campaign-activity-facts';
import { normalizeCampaignActivityRules } from './campaign-activity-rules';

export const segmentBodySchema = z.object({
  name: z.string().trim().min(1).max(160),
  inclusionRuleJson: z.string().max(maxAudienceRuleJson),
  exclusionRulesJson: z.string().max(maxAudienceRuleJson),
}).superRefine((value, context) => {
  try {
    const inclusion = completeInclusionRuleSchema.parse(JSON.parse(value.inclusionRuleJson));
    const exclusions = z.array(completeExclusionRuleSchema).max(50).parse(JSON.parse(value.exclusionRulesJson));
    const predicates = [...flattenPredicates(inclusion), ...exclusions.map(rule => rule.predicate)];
    for (const predicate of predicates) {
      if (!audienceRuleFields.some(([source, field]) => source === predicate.sourceType && field === predicate.field)) {
        throw new Error('Use a field available in the audience editor.');
      }
    }
  } catch {
    context.addIssue({ code: 'custom', message: 'Complete the structured audience conditions using fields available in the editor.' });
  }
});

export type SegmentDefinition = z.infer<typeof segmentBodySchema>;
export type SavedSegment = SegmentDefinition & { id: string; createdAt: number; updatedAt: number };
export const savedSegmentColumns = `id,name,inclusion_rule_json AS inclusionRuleJson,
  exclusion_rules_json AS exclusionRulesJson,created_at AS createdAt,updated_at AS updatedAt`;

export async function prepareSegment(db: D1Database, value: SegmentDefinition, now: Date) {
  const inclusion = completeInclusionRuleSchema.parse(JSON.parse(value.inclusionRuleJson));
  const exclusions = z.array(completeExclusionRuleSchema).parse(JSON.parse(value.exclusionRulesJson));
  const issue = propertyRuleIssue(await propertyDefinitions(db), inclusion, exclusions);
  if (issue) return { issue };
  const activity = await normalizeCampaignActivityRules(db, value, now);
  if (activity.unavailable) return { issue: { error: 'campaign_activity_unavailable', detail: unavailableCampaignActivity } };
  return { value: { ...value, ...activity.rules } };
}

export function savedSegment(db: D1Database, id: string) {
  return db.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments WHERE id=?`).bind(id).first<SavedSegment>();
}

/** The editor and delegated writes store the same prepared rules. Return a statement
 * so callers can couple their receipt to the change in one native transaction. */
export function segmentWrite(db: D1Database, id: string, value: SegmentDefinition | null, now: number,
  options: { creator?: string; expected?: SavedSegment; restoreReceipt?: string;
    authority?: { sql: string; bindings: (string | null)[] } } = {}) {
  const { creator, expected, restoreReceipt, authority } = options;
  const conditions = authority ? [authority.sql] : [];
  const args: (string | number | null)[] = [...(authority?.bindings ?? [])];
  if (creator && value) {
    if (restoreReceipt) {
      conditions.push(`(${latestSegmentReceipt})=? AND NOT EXISTS (SELECT 1 FROM audience_segments WHERE id=?)`);
      args.push(id, restoreReceipt, id);
    }
    const guard = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    return db.prepare(`INSERT INTO audience_segments (id,name,inclusion_rule_json,exclusion_rules_json,created_by,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?${guard}`).bind(id, value.name, value.inclusionRuleJson, value.exclusionRulesJson, creator, now, now, ...args);
  }
  if (expected) {
    conditions.push('updated_at=? AND created_at=? AND name=? AND inclusion_rule_json=? AND exclusion_rules_json=?');
    args.push(expected.updatedAt, expected.createdAt, expected.name, expected.inclusionRuleJson, expected.exclusionRulesJson);
  }
  const guard = conditions.length ? ' AND ' + conditions.join(' AND ') : '';
  if (!value) return db.prepare('DELETE FROM audience_segments WHERE id=?' + guard).bind(id, ...args);
  return db.prepare(`UPDATE audience_segments SET name=?,inclusion_rule_json=?,exclusion_rules_json=?,updated_at=max(?,updated_at+1)
    WHERE id=?${guard}`).bind(value.name, value.inclusionRuleJson, value.exclusionRulesJson, now, id, ...args);
}

export const latestSegmentReceipt = `SELECT id FROM lifecycle_audit_entries
  WHERE entity_type='audience-segment' AND entity_id=? ORDER BY occurred_at DESC,rowid DESC LIMIT 1`;
