import { campaignActivityLinkLabel } from '@/core/features/campaigns/audience-rule-labels';
import { flattenPredicates, maxAudienceRuleJson, type AudiencePredicate, type ExclusionRule, type InclusionRule } from '@/core/features/lifecycle/rules';
import { namedCampaignActivity } from './campaign-activity-facts';

type RuleJson = { inclusionRuleJson: string; exclusionRulesJson: string };
const isNamedActivity = (predicate: AudiencePredicate) => predicate.sourceType === 'campaign' && predicate.field === 'activity';

function withActivityLabels(original: string, rule: unknown, named: AudiencePredicate[]) {
  if (!named.length) return original;
  const labeled = JSON.stringify(rule);
  if (labeled.length <= maxAudienceRuleJson) return labeled;
  // Display labels are optional. The exact identities still fit in the rule.
  for (const predicate of named) {
    delete predicate.campaignName;
    delete predicate.linkLabel;
  }
  return JSON.stringify(rule);
}

/** Resolve display labels from the same recorded identities used by review.
 * Callers validate the rules before this step. Preserve unrelated rule fields.
 */
export async function normalizeCampaignActivityRules(db: D1Database, rules: RuleJson, now: Date) {
  const inclusion: InclusionRule = JSON.parse(rules.inclusionRuleJson);
  const exclusions: ExclusionRule[] = JSON.parse(rules.exclusionRulesJson);
  const namedInclusions = flattenPredicates(inclusion).filter(isNamedActivity);
  const namedExclusions = exclusions.map(rule => rule.predicate).filter(isNamedActivity);
  const named = [...namedInclusions, ...namedExclusions];
  if (!named.length) return { rules, unavailable: false };

  const resolve = namedCampaignActivity(db, now);
  const results = await Promise.all(named.map(async predicate => {
    const result = await resolve(String(predicate.value), predicate.linkId);
    predicate.campaignName = result?.campaign.name.slice(0, 250);
    predicate.linkLabel = result?.link && campaignActivityLinkLabel(result.link);
    return result;
  }));
  return {
    rules: {
      inclusionRuleJson: withActivityLabels(rules.inclusionRuleJson, inclusion, namedInclusions),
      exclusionRulesJson: withActivityLabels(rules.exclusionRulesJson, exclusions, namedExclusions),
    },
    unavailable: results.some(result => !result),
  };
}
