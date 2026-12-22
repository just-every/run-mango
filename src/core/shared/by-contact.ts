import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';

/** One bound value names any number of contacts, so a set read stays one statement. */
export const among = (column: SQLWrapper, ids: string[]): SQL => sql`${column} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`;

/** The rows of each contact, in the order they were read. */
export function byContact<Row extends { contactId: string | null }>(rows: Row[]) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    if (row.contactId === null) continue;
    const group = groups.get(row.contactId);
    if (group) group.push(row);
    else groups.set(row.contactId, [row]);
  }
  return groups;
}
