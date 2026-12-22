import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';

// Test-only control of elapsed time for a built Worker: nothing waits and no result
// is faked. The Worker reads Date as usual, moved ahead. SQLite's own clock stays
// put, so only ever move forward.
const clock = `import { env } from 'cloudflare:workers';
const Real = Date;
let ahead = Number(env.TEST_CLOCK_MS ?? 0);
export function move(ms) { ahead = ms; }
globalThis.Date = class extends Real {
  constructor(...args) { if (args.length) super(...args); else super(Real.now() + ahead); }
  static now() { return Real.now() + ahead; }
};
`;
// The clock loads before the app. A host whose bindings are fixed moves it by request.
const entry = main => `import { move } from './__test_clock.js';
import app from './${main}';
export default { ...app, fetch(request, env, ctx) {
  const url = new URL(request.url);
  if (url.pathname !== '/__test_clock') return app.fetch(request, env, ctx);
  move(Number(url.searchParams.get('ms')));
  return new Response(null, { status: 204 });
} };
`;
const files = main => [['__test_clock_entry.js', entry(main)], ['__test_clock.js', clock]];

/** The same production modules behind the moved clock. */
export function movedClockModules({ modulesRoot, modules }, main) {
  return [...files(main).map(([name, contents]) => ({ type: 'ESModule', path: join(modulesRoot, name), contents })), ...modules];
}

/** A throwaway copy of the server build behind the moved clock, for a host that serves a build from disk. */
export async function movedClockBuild(root) {
  const directory = await mkdtemp(join(tmpdir(), 'moved-clock-')), server = join(directory, 'server');
  const built = resolve(root, 'dist/server');
  await cp(built, server, { recursive: true });
  const config = JSON.parse(await readFile(join(built, 'wrangler.json'), 'utf8'));
  for (const [name, contents] of files(config.main)) await writeFile(join(server, name), contents);
  config.main = '__test_clock_entry.js';
  config.assets.directory = resolve(built, config.assets.directory);
  for (const database of config.d1_databases) database.migrations_dir = resolve(built, database.migrations_dir);
  await writeFile(join(server, 'wrangler.json'), JSON.stringify(config));
  return { wrangler: relative(root, join(server, 'wrangler.json')), remove: () => rm(directory, { recursive: true, force: true }) };
}
