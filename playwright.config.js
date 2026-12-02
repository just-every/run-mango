import {launchOptions} from './tests/support/browser.mjs';
import { evidenceDirectory } from './tests/support/artifacts.mjs';
import { defineConfig } from '@playwright/test';

import { fixtureServer } from './tests/support/fixture-server.mjs';
import { mainFixtureFiles } from './scripts/verification/plan.mjs';
const standalone = process.env.MANGO_MAIN_STANDALONE === '1';
const { baseURL, webServer } = standalone || process.env.MANGO_NO_FIXTURE_SERVER === '1'
  ? {} : await fixtureServer();

export default defineConfig({
  testDir: './tests',
  testIgnore: standalone ? mainFixtureFiles.map(file => `**/${file}`) : undefined,
  outputDir: evidenceDirectory(standalone ? 'main-standalone' : 'main'),
  fullyParallel: true,
  workers: process.env.PLAYWRIGHT_WORKERS ? Number(process.env.PLAYWRIGHT_WORKERS) : 2,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    launchOptions,
    viewport:{width:1440,height:1000},
    baseURL,
    trace: 'off',
  },
  webServer,
});
