// As in the installer preview, serve Vite's complete module graph and assets
// with Wrangler's own Miniflare. Only the compiled files are shared.
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { productionModules } from '@runeditrun/rer/production-modules';

const require = createRequire(import.meta.url);
const { unstable_readConfig, unstable_getMiniflareWorkerOptions } = require('wrangler');
const miniflare = createRequire(require.resolve('wrangler/package.json'))('miniflare');
const [config, port] = process.argv.slice(2);
const selected = unstable_getMiniflareWorkerOptions(unstable_readConfig({ config }));
const { modulesRules, ...options } = selected.workerOptions;
const { vars } = unstable_readConfig({ config: process.env.MANGO_AUTHORING_TEST_CONFIG });
const worker = { ...options, ...await productionModules(selected.main, modulesRules, miniflare),
  bindings: { ...options.bindings, ...vars } };
const runtime = new miniflare.Miniflare({
  ...miniflare.convertV4MiniflareOptions({ host: '127.0.0.1', port: Number(port), cf: false,
    unsafeLocalExplorer: false, workers: [worker, ...selected.externalWorkers] }),
  resourcePersistencePath: join(process.env.MANGO_AUTHORING_TEST_STATE, 'v3'),
});
let stopping;
const stop = () => stopping ??= runtime.dispose();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.once('disconnect', stop);
try {
  const address = await runtime.ready;
  process.send({ port: Number(address.port) });
} catch (error) {
  await stop();
  throw error;
}
