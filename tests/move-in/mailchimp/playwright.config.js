import { defineConfig } from '@playwright/test';
import { evidenceDirectory } from '../../support/artifacts.mjs';

// Kept outside routine verification: build first, then
// pnpm exec playwright test --config tests/move-in/mailchimp/playwright.config.js
export default defineConfig({ testDir: '.', testMatch: '*.rehearsal.ts', fullyParallel: false, workers: 1, retries: 0, timeout: 900_000,
  outputDir: evidenceDirectory('mailchimp-move'), reporter: 'list' });
