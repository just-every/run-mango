import { productConfig } from '@/ext/config';
import { propertyDefinitions, propertyFields, readTypedProperty } from './read';
import type { PropertyDefinition } from './types';
import { formatProperty } from './validation';

export type AudiencePropertyColumns = {
  propertyColumns?: PropertyDefinition[];
  propertyValues?: Record<string, Record<string, string>>;
};

/** Resolve configured columns from the same ledger as contact detail and search. */
export async function audiencePropertyColumns(db: D1Database, ids: string[]): Promise<AudiencePropertyColumns> {
  const keys = productConfig.audiencePropertyKeys;
  if (!keys?.length) return {};

  const definitions = new Map((await propertyDefinitions(db)).map(definition => [definition.key, definition]));
  const propertyColumns = [...new Set(keys)].flatMap(key => {
    const definition = definitions.get(key);
    return definition ? [definition] : [];
  });
  if (!propertyColumns.length) return {};

  const propertyValues: NonNullable<AudiencePropertyColumns['propertyValues']> = {};
  for (let offset = 0; offset < ids.length; offset += 200) {
    const batch = ids.slice(offset, offset + 200);
    const bindings = JSON.stringify(batch);
    const [profiles, journal] = await db.batch<{ contact_id: string; fields_json: string; detail: string; kind: string }>([
      db.prepare('SELECT contact_id, fields_json FROM integration_contact_profiles WHERE contact_id IN (SELECT value FROM json_each(?))').bind(bindings),
      db.prepare(`SELECT contact_id, kind, detail FROM contact_history
        WHERE contact_id IN (SELECT value FROM json_each(?)) AND kind IN ('property-change', 'incumbent-profile')
        ORDER BY occurred_at, id`).bind(bindings),
    ]);
    const fieldsByContact = new Map(profiles.results.map(row => [row.contact_id, JSON.parse(row.fields_json)]));
    const historyByContact = new Map<string, typeof journal.results>();
    for (const row of journal.results) {
      const history = historyByContact.get(row.contact_id) ?? [];
      history.push(row);
      historyByContact.set(row.contact_id, history);
    }
    for (const id of batch) {
      const fields = propertyFields(fieldsByContact.get(id) ?? {}, historyByContact.get(id) ?? []);
      propertyValues[id] = Object.fromEntries(propertyColumns.map(definition => {
        const value = formatProperty(definition, readTypedProperty(definition, fields).value);
        return [definition.key, value ?? ''];
      }));
    }
  }
  return { propertyColumns, propertyValues };
}
