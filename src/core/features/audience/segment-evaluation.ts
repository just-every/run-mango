import { persistLinkHostSources } from '@/core/features/settings/link-hosts';
import { createStoreRepository } from '@/core/features/store/repository';
import { createStoreService } from '@/core/features/store/service';
import { sha256 } from '@/core/shared/ids';
import type { Platform } from '@/core/shared/platform';
import { audienceRuleFreshness, readAudienceRules } from './audience-rule-sources';
import { selectedChannel } from './eligibility';
import { createAudienceRepository } from './repository';
import { createRuleMatcher } from './rule-matcher';

type Contact = Awaited<ReturnType<ReturnType<typeof createAudienceRepository>['listContacts']>>[number];

/** Membership applies saved rules and their exclusions, independent of campaign send eligibility. */
export function createSegmentEvaluator(platform: Platform, now: Date) {
  const repository = createAudienceRepository(platform.database);
  const store = createStoreService(createStoreRepository(platform.database), () => persistLinkHostSources(platform));

  return {
    repository,
    async prepare(segment: { inclusionRuleJson: string; exclusionRulesJson: string }) {
      const rules = await readAudienceRules(repository, segment.inclusionRuleJson, segment.exclusionRulesJson);
      if (!rules.ok) return { status: 'unavailable' as const, detail: rules.detail };
      const { inclusion, exclusions } = rules;
      const matcher = createRuleMatcher(repository, store, now, (id, channel) => selectedChannel(
        repository, id, channel, now,
        async (kind, destination) => repository.hasDestinationSuppression(await sha256(`${platform.config.contactHashSalt}:${destination}`), kind),
      ));
      const campaignIssue = await matcher.campaignRuleIssue(inclusion, exclusions);
      if (campaignIssue) return { status: 'unavailable' as const, detail: campaignIssue };
      const issues = await audienceRuleFreshness(repository, store, rules, now);
      if (issues.length) {
        const detail = [...new Set(issues.map(issue => {
          const message = issue.reason === 'source-sync-failed' ? 'The last sync failed.'
            : issue.reason === 'source-not-synced' ? 'This source has never completed a sync.' : issue.detail;
          return `${issue.sourceType}: ${message}`;
        }))].join(' ');
        return { status: 'unavailable' as const, detail };
      }

      async function matches(contact: Contact) {
        if (contact.mergeLock || !await matcher.groupMatches(contact.id, inclusion, contact)) return false;
        for (const rule of exclusions) {
          if (await matcher.predicateMatches(contact.id, rule.predicate, contact)) return false;
        }
        return true;
      }
      return {
        status: 'available' as const,
        matches,
        async members() {
          const members: Contact[] = [];
          for (const contact of await repository.listContacts()) {
            if (await matches(contact)) members.push(contact);
          }
          return members;
        },
      };
    },
  };
}
