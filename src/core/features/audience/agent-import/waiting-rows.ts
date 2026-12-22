import type { TargetEffect } from '@/vendor/base/import-kit/src/types';
import { normalizeImport } from '../import-normalize';
import { storedFiles } from './files';
import type { Manifest } from './manifest';

/** The rows of files an agent sent that still wait for their import, shaped as a reviewed plan's, so a
 * person's deletion reads both alike. Once the import has started there are none. */
export async function waitingAgentRows(db: D1Database, row: { fingerprint: string; plan_json: string }) {
  const files = await storedFiles(db, row.fingerprint, (JSON.parse(row.plan_json) as Manifest).chunks);
  const rows = files ? normalizeImport({ files }, {}, new Set()).rows : [];
  // A row Mango could not read still names somebody: its text is searched as it was sent.
  const unread = files?.some(file => rows.some(row => row.file === file.name && !row.email && !row.phone)) ? files.map(file => file.csv) : [];
  return { entries: rows.map(payload => ({ source: { payload: payload as unknown }, effects: [] as TargetEffect[] })), unread };
}
