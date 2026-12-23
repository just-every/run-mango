import { insist } from '../../src/vendor/base/portability/storage.mjs';

// The first start of an installation set up with company answers creates this
// installation-local table. It is excluded from archives; those made before
// the exclusion carry it, and no migration of the destination creates it.
const table = 'rer_first_run_rows';
const definition = `CREATE TABLE ${table} (
 run TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, fingerprints TEXT NOT NULL, PRIMARY KEY(run, name))`;
const text = sql => sql.replace(/\s+/g, ' ').trim();

/** Admit an archive that carries the first-run rows, or return the import unchanged. Its rows are never kept. */
export async function admitFirstRunRows(db, manifest, policy, migrations) {
  const carried = manifest.tables.find(entry => entry.name === table);
  if (!carried) return { policy, migrations: () => migrations(policy), settle: async () => {} };
  insist(text(carried.sql) === text(definition), `schema_mismatch:definition:${table}`, 409);
  const present = await db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").bind(table).first();
  if (!present) await db.prepare(definition).run();
  const admitted = { ...policy, excludeTables: policy.excludeTables.filter(name => name !== table), replaceableTables: [...policy.replaceableTables, table] };
  return {
    policy: admitted,
    migrations: () => migrations(admitted, [definition]),
    // The rows name what the source's first start wrote; here every row came from the archive.
    settle: async restored => { if (restored || !present) await db.prepare(present ? `DELETE FROM ${table}` : `DROP TABLE ${table}`).run(); },
  };
}
