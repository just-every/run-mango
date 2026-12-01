import type {Platform} from '@/core/shared/platform';
import {sha256} from '@/core/shared/ids';
import {parseStructuredRules} from '@/core/features/lifecycle/rules';
import {persistLinkHostSources} from '@/core/features/settings/link-hosts';
import {createStoreRepository} from '@/core/features/store/repository';
import {createStoreService, type CommerceSourceType} from '@/core/features/store/service';
import {selectedChannel} from './eligibility';
import {propertyRuleIssue} from './properties/rule-validation';
import type {PropertyDefinition} from './properties/types';
import {createAudienceRepository} from './repository';
import {createRuleMatcher} from './rule-matcher';
import {segmentAvailability} from './segment-availability';

type Repository = ReturnType<typeof createAudienceRepository>;
type Contact = NonNullable<Awaited<ReturnType<Repository['getContact']>>>;
type SavedRules = {inclusion:string; exclusions:string};

export class SegmentUnavailable extends Error {}

/** Evaluate saved membership independently of send eligibility, using one
 * installation, observation time and prediction fit per read. */
export function createMembershipReader(platform: Platform, repository: Repository) {
  const now = new Date();
  const store = createStoreService(createStoreRepository(platform.database), () => persistLinkHostSources(platform));
  const matcher = createRuleMatcher(repository, store, now, (id, channel) => selectedChannel(repository, id, channel, now,
    async (c, destination) => repository.hasDestinationSuppression(await sha256(`${platform.config.contactHashSalt}:${destination}`), c)));

  async function prepare(saved: SavedRules, definitions: PropertyDefinition[]) {
    const rules = parseStructuredRules(saved.inclusion, saved.exclusions);
    if (!rules.ok || propertyRuleIssue(definitions, rules.inclusion, rules.exclusions))
      return {unavailable: 'Review the conditions in this saved segment.'} as const;
    const issues = await segmentAvailability(repository, rules.inclusion, rules.exclusions, matcher.predictions);
    if (issues.length) return {unavailable: issues.map(issue => issue.detail).join(' ')} as const;
    const sources = rules.sourceTypes.map(type => type === 'browsing' ? 'browsing-event' : type) as CommerceSourceType[];
    if ((await store.freshness(sources, now)).length)
      return {unavailable: 'The sources for this segment need a successful, current sync.'} as const;
    return {matches: async (contact: Contact) =>
      await matcher.groupMatches(contact.id, rules.inclusion, contact) &&
      !(await Promise.all(rules.exclusions.map(rule => matcher.predicateMatches(contact.id, rule.predicate, contact)))).some(Boolean)} as const;
  }
  return {prepare, predictions: matcher.predictions};
}

export async function searchSavedSegment(platform: Platform, id: string) {
  const repository = createAudienceRepository(platform.database);
  const saved = await platform.database.$client.prepare(
    'SELECT inclusion_rule_json inclusion, exclusion_rules_json exclusions FROM audience_segments WHERE id=?'
  ).bind(id).first<SavedRules>();
  if (!saved) return [];
  const rule = await createMembershipReader(platform, repository).prepare(saved, await repository.segmentPropertyDefinitions());
  if (rule.unavailable !== undefined) throw new SegmentUnavailable(rule.unavailable);
  const ids: string[] = [];
  for (const contact of await repository.listContacts()) {
    if (!contact.mergeLock && await rule.matches(contact)) ids.push(contact.id);
  }
  return ids;
}
