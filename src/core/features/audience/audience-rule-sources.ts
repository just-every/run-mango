import { flattenPredicates, parseStructuredRules, productIdsFromRules } from '@/core/features/lifecycle/rules';
import type { CommerceSourceType, createStoreService } from '@/core/features/store/service';
import { propertyRuleIssue } from './properties/rule-validation';
import type { createAudienceRepository } from './repository';
import { segmentAvailability } from './segment-availability';
import { productCoverage, ruleCoverage, type CoverageStore } from './source-coverage';

type Repository = ReturnType<typeof createAudienceRepository>;
type Store = Pick<ReturnType<typeof createStoreService>, 'freshness'> & CoverageStore;

export function storeSourceType(sourceType: string): CommerceSourceType {
  return (sourceType === 'browsing' ? 'browsing-event' : sourceType) as CommerceSourceType;
}

export async function readAudienceRules(repository: Repository, inclusion: string, exclusions: string) {
  const parsed = parseStructuredRules(inclusion, exclusions);
  if (!parsed.ok) return parsed;
  const issue = propertyRuleIssue(await repository.segmentPropertyDefinitions(), parsed.inclusion, parsed.exclusions);
  if (issue) return { ok: false as const, detail: issue.error + ': ' + issue.property };
  for (const predicate of [...flattenPredicates(parsed.inclusion), ...parsed.exclusions.map(rule => rule.predicate)]) {
    if (predicate.sourceType === 'campaign' && !await repository.followupExists(String(predicate.value))) {
      return { ok: false as const, detail: 'The saved follow-up audience is unavailable. Choose an existing source before review.' };
    }
  }
  const products = productIdsFromRules(parsed.inclusion, parsed.exclusions);
  return { ...parsed, products };
}

export async function audienceRuleFreshness(
  repository: Repository, store: Store, rules: Extract<Awaited<ReturnType<typeof readAudienceRules>>, { ok: true }>, now: Date,
) {
  const { inclusion, exclusions, products } = rules;
  const sources = [...new Set([...rules.sourceTypes.map(storeSourceType), ...(products.length ? ['order', 'refund'] as const : [])])];
  return [
    ...await store.freshness(sources, now),
    ...await productCoverage(store, products, now),
    ...await ruleCoverage(store, inclusion, exclusions, now),
    ...await segmentAvailability(repository, inclusion, exclusions),
  ];
}
