import { productConfig } from '@/ext/config';
import { propertyDefinitions, propertyFields, readTypedProperty } from './read';
import { formatProperty } from './validation';
import type { PropertyDefinition } from './types';

/** Installation-selected properties that appear on entry, the ledger and selected CSVs. */
export async function audiencePropertyColumns(db: D1Database) {
  const keys = productConfig.audiencePropertyColumns ?? [];
  if (!keys.length) return [];
  const definitions = new Map((await propertyDefinitions(db)).map(definition => [definition.key, definition]));
  return [...new Set(keys)].flatMap(key => {
    const definition = definitions.get(key);
    return definition ? [definition] : [];
  });
}

export async function withAudiencePropertyValues<T extends { id: string }>(
  db: D1Database, contacts: T[], columns: PropertyDefinition[], selectionCsv = false,
): Promise<Array<T & { propertyValues?: Record<string, string | undefined> }>> {
  if (!columns.length || !contacts.length) return contacts;
  const ids = JSON.stringify(contacts.map(contact => contact.id));
  const [profiles, history] = await Promise.all([
    db.prepare(`SELECT contact_id, fields_json FROM integration_contact_profiles
      WHERE contact_id IN (SELECT value FROM json_each(?))`).bind(ids).all<{contact_id: string; fields_json: string}>(),
    db.prepare(`SELECT contact_id, kind, detail FROM contact_history
      WHERE contact_id IN (SELECT value FROM json_each(?))
        AND kind IN ('property-change', 'incumbent-profile')
      ORDER BY occurred_at, id`).bind(ids).all<{contact_id: string; kind: string; detail: string}>(),
  ]);
  const fields = new Map(profiles.results.map(row => [row.contact_id, JSON.parse(row.fields_json)]));
  const changes = new Map<string, typeof history.results>();
  for (const row of history.results) {
    const rows = changes.get(row.contact_id) ?? [];
    rows.push(row);
    changes.set(row.contact_id, rows);
  }
  return contacts.map(contact => {
    const values = propertyFields(fields.get(contact.id) ?? {}, changes.get(contact.id) ?? []);
    const propertyValues = Object.fromEntries(columns.map(definition => {
      const {value} = readTypedProperty(definition, values);
      // Preserve a list choice containing its own separator, or a choice that
      // could be mistaken for an array. Ordinary choices stay spreadsheet-readable.
      const formatted = selectionCsv && Array.isArray(value) && value.some(choice => /[;]|^\[/.test(choice))
        ? JSON.stringify(value) : formatProperty(definition, value);
      return [definition.key, formatted];
    }));
    return {...contact, propertyValues};
  });
}
