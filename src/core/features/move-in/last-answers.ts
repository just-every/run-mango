import { normalizeConsent } from './archive-review';
import { sourceOf, type LastAnswers } from './incumbent-policy';

const unnamed = sourceOf('').key;
const exportDate = /[-_. ]*(?<!\d)(?:19|20)\d\d[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01])(?:[-_. t]?[0-2]\d[-_.:]?[0-5]\d(?:[-_.:]?[0-5]\d)?z?)?(?!\d)/g;

/** The list a source stands for. A tool puts the day of the export in the file's name and a browser adds
 * a copy number; every other difference in the name is another list. */
function listOf(sourceKey: string) {
  const list = sourceKey.toLowerCase().replace(/ ?\(\d+\)(?=\.csv$)/, '').replace(exportDate, '');
  return /(^|[:/])(\.csv)?$/.test(list) ? sourceKey : list;
}

/** Puts what this person answered last time for the same list beside each source, to look at and confirm.
 * It is never an answer by itself. Nothing is offered when the newest answers are somebody else's, were
 * withdrawn or were given to another version of the statements. */
export async function withLastAnswers<Source extends { sourceKey: string }>(db: D1Database, sources: Source[], operatorId: string, version: (sourceKey: string) => string) {
  if (!sources.length) return sources;
  const { results: given } = await db.prepare(`SELECT id,source_key FROM consent_attestations
    WHERE EXISTS(SELECT 1 FROM json_each(answers_json) WHERE value<>'') ORDER BY created_at DESC,rowid DESC LIMIT 1000`).all<{ id: string; source_key: string }>();
  const newest = new Map(sources.filter(source => source.sourceKey !== unnamed).map(source => [source.sourceKey, given.find(row => listOf(row.source_key) === listOf(source.sourceKey))?.id]));
  const { results: rows } = await db.prepare(`SELECT id,source_name,wording_version,wording_json,answers_json,scope_json,created_at FROM consent_attestations
    WHERE id IN (SELECT value FROM json_each(?)) AND operator_id=? AND revoked_at IS NULL`).bind(JSON.stringify([...newest.values()].filter(Boolean)), operatorId)
    .all<{ id: string; source_name: string; wording_version: string; wording_json: string; answers_json: string; scope_json: string; created_at: number }>();
  return sources.map(source => {
    const row = rows.find(item => item.id === newest.get(source.sourceKey) && item.wording_version === version(source.sourceKey));
    if (!row) return source;
    const last: LastAnswers = { at: row.created_at, sourceName: row.source_name, statements: JSON.parse(row.wording_json).statements, answers: JSON.parse(row.answers_json), scope: normalizeConsent(JSON.parse(row.scope_json)) };
    return { ...source, last };
  });
}
