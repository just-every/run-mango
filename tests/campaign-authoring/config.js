import { evidenceDirectory } from '../support/artifacts.mjs';
import {defineConfig} from '@playwright/test';
import { fixtureServer } from '../support/fixture-server.mjs';
import { launchOptions } from '../support/browser.mjs';
// Give the placement step its own empty installation and selectable title
// when running the authoring suite on its own.
process.env.MANGO_FOCUSED_AUTHORING = '1';
const { baseURL, webServer } = await fixtureServer();
export default defineConfig({outputDir: evidenceDirectory('campaign-authoring'),testDir:'.',testMatch:'**/*.spec.ts',workers:1,fullyParallel:false,reporter:'list',timeout:120000,use:{viewport:{width:1440,height:1000},baseURL,headless:true,launchOptions,actionTimeout:15000},webServer});
