import { productConfig } from '@/ext/config';
import { propertyDefinitions, propertyFields, readTypedProperty } from './read';
import type { PropertyDefinition } from './types';
import { formatProperty } from './validation';

export type AudiencePropertyColumns = {
  propertyColumns?: PropertyDefinition[];
  propertyValues?: Record<string, Record<string, string>>;
};

type PropertyScope = string[] | {jobId: string};

/** Resolve configured columns from the same ledger as contact detail and search. */
export async function audiencePropertyColumns(db: D1Database, scope?: PropertyScope): Promise<AudiencePropertyColumns> {
  const keys = [...(productConfig.audiencePropertyColumns ?? []), ...(productConfig.audiencePropertyKeys ?? [])];
  if (!keys?.length) return {};

  const definitions = new Map((await propertyDefinitions(db)).map(definition => [definition.key, definition]));
  const propertyColumns = [...new Set(keys)].flatMap(key => {
    const definition = definitions.get(key);
    return definition ? [definition] : [];
  });
  if (!propertyColumns.length) return {};
  if (!scope) return { propertyColumns };

  const csv = Boolean(scope && !Array.isArray(scope));
  const predicate = Array.isArray(scope)
    ? 'contact_id IN (SELECT value FROM json_each(?))'
    : scope ? "contact_id IN (SELECT contact_id FROM contact_bulk_items WHERE job_id=? AND state='succeeded')" : '1';
  const bindings = Array.isArray(scope) ? [JSON.stringify(scope)] : scope ? [scope.jobId] : [];
  const [profiles, journal] = await db.batch<{ contact_id: string; fields_json: string; detail: string; kind: string }>([
    db.prepare(`SELECT contact_id, fields_json FROM integration_contact_profiles WHERE ${predicate}`).bind(...bindings),
    db.prepare(`SELECT contact_id, kind, detail FROM contact_history
      WHERE ${predicate} AND kind IN ('property-change', 'incumbent-profile')
      ORDER BY occurred_at, id`).bind(...bindings),
  ]);
  const fieldsByContact = new Map(profiles.results.map(row => [row.contact_id, JSON.parse(row.fields_json)]));
  const historyByContact = new Map<string, typeof journal.results>();
  for (const row of journal.results) {
    const history = historyByContact.get(row.contact_id) ?? [];
    history.push(row);
    historyByContact.set(row.contact_id, history);
  }
  const propertyValues: NonNullable<AudiencePropertyColumns['propertyValues']> = {};
  for (const id of new Set([...fieldsByContact.keys(), ...historyByContact.keys()])) {
    const fields = propertyFields(fieldsByContact.get(id) ?? {}, historyByContact.get(id) ?? []);
    propertyValues[id] = Object.fromEntries(propertyColumns.map(definition => {
      const {value, error} = readTypedProperty(definition, fields);
      if (csv) {
        // Preserve the original value of invalid legacy data so import can report it.
        return [definition.key, JSON.stringify(error ? fields[definition.key] : value ?? undefined) ?? ''];
      }
      return [definition.key, formatProperty(definition, value) ?? ''];
    }));
  }
  return { propertyColumns, propertyValues };
}
