import { fileRecords } from '../src/vendor/base/portability/files.mjs';
import { readFileSync } from 'node:fs';

const { id: product } = JSON.parse(readFileSync(new URL('../edition.json', import.meta.url), 'utf8'));

async function check(path) {
  let manifest, closing;
  for await (const record of fileRecords(path)) {
    if (record.kind === 'manifest') manifest = record;
    if (record.kind === 'closing') closing = record;
  }
  if (manifest.product !== product) throw new Error('different_product');
  return {
    contentHash: closing.contentHash,
    tables: manifest.tables.length,
    rows: manifest.tables.reduce((sum, table) => sum + table.count, 0),
    assets: manifest.objects.length,
    payloads: manifest.payloads.length,
  };
}

const [source, restored, ...extra] = process.argv.slice(2);
if (!source || extra.length) {
  process.stderr.write('Usage: npm run backup:check -- ARCHIVE [RESTORED_ARCHIVE]\n');
  process.exitCode = 2;
} else {
  try {
    const original = await check(source);
    if (restored) {
      const roundTrip = await check(restored);
      const equal = original.contentHash === roundTrip.contentHash;
      console.log(JSON.stringify({ original, restored: roundTrip, equal }, null, 2));
      if (!equal) process.exitCode = 1;
    } else {
      console.log(JSON.stringify(original, null, 2));
    }
  } catch {
    process.stderr.write('Backup check failed. Use a readable Mango archive with a valid integrity receipt.\n');
    process.exitCode = 2;
  }
}
