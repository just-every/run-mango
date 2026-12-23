import type { createStoreService } from '@/core/features/store/service';
import { sha256 } from '@/core/shared/ids';
import type { createAudienceRepository } from './repository';
import { readPreferenceRestriction, readPreferenceRestrictions, type PreferenceCampaign, type PreferenceRestriction } from './preference-eligibility';
import { byContact } from './segment-facts';
import type { Channel } from './service';
import type { CoverageStore } from './source-coverage';

type Repository = ReturnType<typeof createAudienceRepository>;
type Store = Pick<ReturnType<typeof createStoreService>, 'freshness' | 'sourceActivities' | 'sourceRecords' | 'sourceActivitiesFor' | 'sourceRecordsFor'> & CoverageStore;

/** What an eligibility decision reads. */
export type AudienceFacts = {
  repository: Repository;
  store: Store;
  isSuppressed: (channel: Channel, destination: string, contactId: string) => Promise<boolean>;
  restriction: (contactId: string, campaign?: PreferenceCampaign) => Promise<PreferenceRestriction | null | undefined>;
  /** Store authority moved since the first read. */
  changed: () => Promise<boolean>;
};

// D1 Paid permits 1,000 statements per invocation. A page costs about ten,
// however many contacts it holds, and keeps each response small.
const pageSize = 500;

/** Reads each fact once for one evaluation. After listContacts it reads a page of
 * contacts at a time. Every contact still gets its own decision. Never keep this
 * beyond one evaluation: each handoff check starts again from current facts. */
export function audienceFacts(repository: Repository, store: Store, salt: () => string): AudienceFacts {
  const kept = new Map<string, Promise<unknown>>();
  const pages = new Map<string, string[]>();
  const contacts = new Map<string, Awaited<ReturnType<Repository['listContacts']>>[number]>();
  const once = <T>(key: string, read: () => Promise<T>) => {
    if (!kept.has(key)) kept.set(key, read());
    return kept.get(key) as Promise<T>;
  };
  const page = <T>(kind: string, contactId: string, read: (ids: string[]) => Promise<T>) => {
    const ids = pages.get(contactId) ?? [contactId];
    return once(`${kind}:${ids[0]}`, () => read(ids));
  };
  const rows = async <T extends { contactId: string | null }>(kind: string, contactId: string, read: (ids: string[]) => Promise<T[]>) =>
    (await page(kind, contactId, async ids => byContact(await read(ids)))).get(contactId) ?? [];

  const facts = {
    ...repository,
    async listContacts() {
      const list = await repository.listContacts();
      for (let offset = 0; offset < list.length; offset += pageSize) {
        const ids = list.slice(offset, offset + pageSize).map(contact => contact.id);
        for (const id of ids) pages.set(id, ids);
      }
      for (const contact of list) contacts.set(contact.id, contact);
      return list;
    },
    getContact: async (id: string) => contacts.get(id) ?? once(`contact:${id}`, async () => repository.getContact(id)),
    listEmails: (id: string) => rows('emails', id, ids => repository.listEmailsFor(ids)),
    listPhones: (id: string) => rows('phones', id, ids => repository.listPhonesFor(ids)),
    listConsent: (id: string) => rows('consent', id, ids => repository.listConsentFor(ids)),
    lastQualifyingActivity: async (id: string, now: Date) =>
      (await page(`activity:${now.getTime()}`, id, ids => repository.lastQualifyingActivityFor(ids, now))).get(id),
    importedHistoryWindow: async (id: string, now: Date, cutoff: number) =>
      (await page(`history:${now.getTime()}:${cutoff}`, id, ids => repository.importedHistoryWindowFor(ids, now, cutoff))).get(id)!,
    segmentProfile: async (id: string) => (await page('profile', id, ids => repository.segmentProfilesFor(ids))).get(id)!,
    segmentClicked: async (id: string, channel: Channel, from: Date, now: Date) =>
      (await page(`clicked:${channel}:${from.getTime()}:${now.getTime()}`, id, ids => repository.segmentClickedFor(ids, channel, from, now))).has(id),
    segmentTopicsOff: async (id: string) => (await page('topics-off', id, ids => repository.segmentTopicsOffFor(ids))).get(id) ?? [],
    segmentPaid: async (id: string) => (await page('paid', id, ids => repository.segmentPaidFor(ids))).has(id),
    segmentCampaignActivity: async (id: string, ...rule: ParametersAfterFirst<Repository['segmentCampaignActivity']>) =>
      (await page(`campaign:${JSON.stringify(rule)}`, id, ids => repository.segmentCampaignActivityFor(ids, ...rule))).has(id),
    followupMember: async (cohort: string, id: string) => (await page(`followup:${cohort}`, id, ids => repository.followupMembers(cohort, ids))).has(id),
    // Only the address selected for this contact matches, so ask about every address on the page.
    matchesSignupCohort: async (...[scope, id, destination]: Parameters<Repository['matchesSignupCohort']>) =>
      (await page(`cohort:${JSON.stringify(scope)}`, id, async ids => {
        const emails = (await Promise.all(ids.map(entry => facts.listEmails(entry)))).flat();
        return repository.signupCohortAddresses(scope, emails.map(row => [row.contactId, row.email]));
      })).has(`${id}:${destination}`),
    mergedIntoContact: async (id: string, since: number) => !contacts.has(id) ? repository.mergedIntoContact(id, since) : [...(await once(`merged:${since}`, () => repository.mergeSourcesBySurvivor(since)))(id)],
    segmentCatalogProduct: (id: string) => once(`product:${id}`, () => repository.segmentCatalogProduct(id)),
    segmentPropertyDefinitions: () => once('definitions', () => repository.segmentPropertyDefinitions()),
    segmentCatalogCoverage: (field: Parameters<Repository['segmentCatalogCoverage']>[0]) => once(`catalog:${field}`, () => repository.segmentCatalogCoverage(field)),
    sourceGeneration: () => once('generation', () => repository.sourceGeneration()),
    activeHoldout: (now: Date) => once(`holdout:${now.getTime()}`, () => repository.activeHoldout(now)),
  } as Repository;

  return {
    repository: facts,
    store: {
      freshness: (types, now) => once(`fresh:${types}:${now?.getTime()}`, () => store.freshness(types, now)),
      ...(store.intervalCoverage ? { intervalCoverage: (types, from, now) =>
        once(`interval:${types}:${from.getTime()}:${now.getTime()}`, () => store.intervalCoverage!(types, from, now)) } : {}),
      ...(store.observationCoverage ? { observationCoverage: (type, from, purpose) =>
        once(`observed:${type}:${from.getTime()}:${purpose}`, () => store.observationCoverage!(type, from, purpose)) } : {}),
      sourceRecords: id => rows('records', id, ids => store.sourceRecordsFor(ids)),
      sourceActivities: id => rows('activities', id, ids => store.sourceActivitiesFor(ids)),
    } as Store,
    async isSuppressed(channel, destination, contactId) {
      const hash = (value: string) => sha256(`${salt()}:${value}`);
      const suppressed = await page(`suppressed:${channel}`, contactId, async ids => {
        const addresses = (await Promise.all(ids.map(async id => channel === 'email'
          ? (await facts.listEmails(id)).map(row => row.email) : (await facts.listPhones(id)).map(row => row.phoneE164)))).flat();
        return repository.suppressedDestinations(await Promise.all(addresses.map(hash)), channel);
      });
      return suppressed.has(await hash(destination));
    },
    restriction: async (id, campaign) => !contacts.has(id) ? readPreferenceRestriction(repository.preferenceDatabase, id, campaign) : (await once(`restrictions:${JSON.stringify(campaign)}`,
      () => readPreferenceRestrictions(repository.preferenceDatabase, campaign))).get(id),
    changed: async () => await facts.sourceGeneration() !== await repository.sourceGeneration(),
  };
}

type ParametersAfterFirst<T> = T extends (first: never, ...rest: infer R) => unknown ? R : never;
