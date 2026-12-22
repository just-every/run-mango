import type { createStoreRepository } from '@/core/features/store/repository';
import type { createContactFacts } from './contact-facts';
import type { PreferenceCampaign, PreferenceRestriction } from './preference-eligibility';
import { propertyPersonalisation } from './properties/read';
import type { PropertyDefinition } from './properties/types';
import type { createAudienceRepository } from './repository';

type Facts = ReturnType<typeof createContactFacts>;
type Repository = ReturnType<typeof createAudienceRepository>;
type Store = Pick<ReturnType<typeof createStoreRepository>, 'sourceRecordsOf' | 'sourceActivitiesOf'>;
type Reader = <Args extends unknown[], Value>(read: (ids: string[], ...args: Args) => Promise<Map<string, Value>>) =>
  (id: string, ...args: Args) => Promise<Value | undefined>;

/** The questions eligibility and rules ask about one contact, answered through the given reader. */
function contactReads(facts: Facts, reader: Reader, definitions: () => Promise<PropertyDefinition[]>) {
  const contact = reader(facts.contacts), emails = reader(facts.emails), phones = reader(facts.phones), consent = reader(facts.consent);
  const history = reader(facts.importedHistory), profile = reader(facts.profiles), clicked = reader(facts.clicked), paid = reader(facts.paid);
  return {
    getContact: contact,
    listEmails: async (id: string) => await emails(id) ?? [],
    listPhones: async (id: string) => await phones(id) ?? [],
    listConsent: async (id: string) => await consent(id) ?? [],
    lastQualifyingActivity: reader(facts.lastActivity),
    importedHistoryWindow: async (id: string, now: Date, cutoff: number) => (await history(id, now, cutoff))!,
    segmentProfile: async (id: string) => ({ ...(await profile(id))!, definitions: await definitions() }),
    async propertyPersonalisation(id: string) {
      const known = await definitions();
      return known.length ? propertyPersonalisation(known, (await profile(id))!.fields) : {};
    },
    segmentClicked: async (id: string, channel: 'email' | 'sms', from: Date, now: Date) => await clicked(id, channel, from, now) ?? false,
    segmentPaid: async (id: string) => await paid(id) ?? false,
    preferenceRestriction: reader<[campaign?: PreferenceCampaign], PreferenceRestriction>(facts.preferences),
  };
}

/** Each question is its own read, as fresh as the moment it is asked. */
export const singleContactReads = (facts: Facts, definitions: () => Promise<PropertyDefinition[]>) =>
  contactReads(facts, read => async (id, ...args) => (await read([id], ...args)).get(id), definitions);

const once = <Value>(read: () => Promise<Value>) => {
  let held: Promise<Value> | undefined;
  return () => held ??= read();
};

/** Read a fact for a run of the listed contacts when the first of them is asked for, and keep that run only. */
function runReader(ids: string[], size: number): Reader {
  const runs = new Map(ids.map((id, index) => [id, Math.floor(index / size)]));
  return read => {
    const held = new Map<string, { run: number; rows: ReturnType<typeof read> }>();
    return async (id, ...args) => {
      const run = runs.get(id);
      if (run === undefined) throw new Error('The contact is not part of this evaluation.');
      const key = JSON.stringify(args);
      let current = held.get(key);
      if (current?.run !== run) held.set(key, current = { run, rows: read(ids.slice(run * size, (run + 1) * size), ...args) });
      return (await current.rows).get(id);
    };
  };
}

/** The repository and store as one evaluation of the listed contacts sees them. It answers the same
 * questions with the same statements, for thousands of contacts at a time instead of one, and is
 * dropped with the evaluation. Ask in the listed order. */
export function contactSet<S extends Store>(repository: Repository, store: S, contactIds: string[]) {
  const ids = [...new Set(contactIds)], { contactFacts } = repository;
  const definitions = once(repository.segmentPropertyDefinitions), suppressed = once(contactFacts.suppressed);
  let merges: ReturnType<Repository['mergeSourcesBySurvivor']> | undefined;
  // Order and event payloads are far larger than the other facts.
  const payloads = runReader(ids, 500);
  const records = payloads(store.sourceRecordsOf), activities = payloads(store.sourceActivitiesOf);
  const reads: Repository = {
    ...repository,
    ...contactReads(contactFacts, runReader(ids, 5000), definitions),
    segmentPropertyDefinitions: definitions,
    hasDestinationSuppression: async (hash, channel) => (await suppressed()).has(`${channel}:${hash}`),
    mergedIntoContact: async (id, since) => [...(await (merges ??= repository.mergeSourcesBySurvivor(since)))(id)],
  };
  return {
    repository: reads,
    store: {
      ...store,
      sourceRecords: async (id: string) => await records(id) ?? [],
      sourceActivities: async (id: string) => await activities(id) ?? [],
    },
  };
}
