import { Buffer } from 'node:buffer';
import { readCapped } from '@/core/api/read-capped';
import type { ImportFile } from '../import-types';

export const maxFileBytes = 10_000_000;
export type SentFile = { name: string; source: string; text?: string; gzip?: string; columns?: Record<string, string> };
export class FileProblem extends Error {}

async function unpack(file: SentFile) {
  if ((file.text === undefined) === (file.gzip === undefined)) throw new FileProblem(`Send ${file.name} as text or as gzip, one of the two.`);
  const over = `The files are larger than ${maxFileBytes / 1_000_000} MB once unpacked. Split them into several imports.`;
  if (file.text !== undefined) return file.text;
  let bytes: Uint8Array | undefined;
  try { bytes = await readCapped(new Blob([Buffer.from(file.gzip!, 'base64')]).stream().pipeThrough(new DecompressionStream('gzip')), maxFileBytes); }
  catch { throw new FileProblem(`${file.name} is not a gzip file in base64.`); }
  if (!bytes) throw new FileProblem(over);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw new FileProblem(`${file.name} is not UTF-8 text. Save it as UTF-8 CSV first.`); }
}

export const unpackFiles = (files: SentFile[]): Promise<ImportFile[]> => Promise.all(files.map(async file => ({
  name: file.name, preset: file.source, csv: await unpack(file), ...(file.columns ? { mapping: file.columns } : {}),
})));

// The files wait beside the plan in rows D1 can hold, until the import starts.
const chunkLength = 512_000;
export function fileChunks(files: ImportFile[]) {
  const content = JSON.stringify(files), chunks: string[] = [];
  for (let offset = 0; offset < content.length;) {
    let end = Math.min(offset + chunkLength, content.length);
    if (end < content.length && /[\uD800-\uDBFF]/u.test(content[end - 1])) end--;
    chunks.push(content.slice(offset, end)); offset = end;
  }
  return chunks;
}

export async function storedFiles(db: D1Database, planId: string, chunks: number | undefined): Promise<ImportFile[] | undefined> {
  if (!chunks) return undefined;
  const rows = (await db.prepare('SELECT content FROM audience_import_plan_chunks WHERE fingerprint=? ORDER BY ordinal').bind(planId).all<{ content: string }>()).results;
  return rows.length === chunks ? JSON.parse(rows.map(row => row.content).join('')) : undefined;
}
