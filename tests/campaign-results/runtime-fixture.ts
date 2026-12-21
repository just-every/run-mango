import { buildFixture } from '../support/build-fixture.mjs';
import { test as base, type PlaywrightTestArgs, type PlaywrightWorkerArgs, type TestInfo } from '@playwright/test';
import { authoringRuntime } from '../campaign-authoring/browser-runtime.mjs';

// Serve the compiled results fixture per worker. Each test still gets new
// browser contexts and the existing explicit campaign seed/reset actions.
export let runtime: Awaited<ReturnType<typeof authoringRuntime>>;
export const test = base.extend<{}, { resultsRuntime: typeof runtime }>({
  resultsRuntime: [async ({}, use) => {
    const builtWorker = await buildFixture('campaign-results', './tests/campaign-results/worker.ts');
    runtime = await authoringRuntime({ suite: 'campaign-results', builtWorker, startupTimeout: 90000 });
    try { await use(runtime); } finally { await runtime.close(); }
  }, { scope: 'worker', auto: true }],
});
export const contract = (id: string, title: string, body: (args: PlaywrightTestArgs & PlaywrightWorkerArgs, info: TestInfo) => Promise<void>) => test(`[${id}] ${title}`, body);
