import { persistLinkHostSources } from '@/core/features/settings/link-hosts';
import { createStoreRepository } from '@/core/features/store/repository';
import { createStoreService } from '@/core/features/store/service';
import { sha256 } from '@/core/shared/ids';
import type { Platform } from '@/core/shared/platform';
import { audienceRuleFreshness, readAudienceRules } from './audience-rule-sources';
import { contactSet } from './contact-set';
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
      type Reads = Pick<ReturnType<typeof contactSet<typeof store>>, 'repository' | 'store'>;
      const matcherFor = (reads: Reads) => createRuleMatcher(reads.repository, reads.store, now, (id, channel) => selectedChannel(
        reads.repository, id, channel, now,
        async (kind, destination) => reads.repository.hasDestinationSuppression(await sha256(`${platform.config.contactHashSalt}:${destination}`), kind),
      ));
      const single = matcherFor({ repository, store });
      const campaignIssue = await single.campaignRuleIssue(inclusion, exclusions);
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

      async function matches(contact: Contact, matcher = single) {
        if (contact.mergeLock || !await matcher.groupMatches(contact.id, inclusion, contact)) return false;
        for (const rule of exclusions) {
          if (await matcher.predicateMatches(contact.id, rule.predicate, contact)) return false;
        }
        return true;
      }
      return {
        status: 'available' as const,
        matches: (contact: Contact) => matches(contact),
        async members() {
          const members: Contact[] = [], contacts = await repository.listContacts();
          const matcher = matcherFor(contactSet(repository, store, contacts.map(contact => contact.id)));
          for (const contact of contacts) {
            if (await matches(contact, matcher)) members.push(contact);
          }
          return members;
        },
      };
    },
  };
}
