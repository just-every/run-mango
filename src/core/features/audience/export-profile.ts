import { createSegmentFacts } from './segment-facts';

const profilesPerRead = 5000;
/** A tag may itself hold a comma or a quotation mark, so each one is quoted. */
const tagCell = (tags: string[]) => tags.map(tag => `"${tag.replaceAll('"', '""')}"`).join(',');
const fieldCell = (value: unknown) => value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);

/** Each contact's current tags and profile fields as plain columns, for a spreadsheet or another email tool.
 * Tags changed in Mango are kept outside the ledger, so these columns are the only place they leave by. */
export async function profileExportColumns(db: D1Database, contactIds: string[], configured: string[]) {
  const facts = createSegmentFacts(db);
  const pages = Array.from({ length: Math.ceil(contactIds.length / profilesPerRead) }, (_, page) =>
    contactIds.slice(page * profilesPerRead, (page + 1) * profilesPerRead));
  const profiles = new Map((await Promise.all(pages.map(ids => facts.segmentProfilesFor(ids)))).flatMap(page => [...page]));
  // The importer also records each list name as a field of its own; importedTopics already carries them all.
  const names = [...new Set([...profiles.values()].flatMap(profile => Object.keys(profile.fields)))]
    .filter(name => !name.startsWith('imported-topic:') && !configured.includes(name)).sort();
  const used = new Map<string, number>();
  const fieldHeaders = names.map(name => {
    // Two sources may spell one field differently. A repeated header would make the file unreadable.
    const spelling = name.trim().toLowerCase(), count = (used.get(spelling) ?? 0) + 1;
    used.set(spelling, count);
    return `Field: ${name.trim()}${count > 1 ? ` (${count})` : ''}`;
  });
  return {
    header: ['tags', ...fieldHeaders],
    row(contactId: string) {
      const profile = profiles.get(contactId);
      return [tagCell(profile?.tags ?? []), ...names.map(name => fieldCell(profile?.fields[name]))];
    },
  };
}
