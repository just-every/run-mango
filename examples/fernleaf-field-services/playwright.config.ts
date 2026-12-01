import { defineConfig } from '@playwright/test';
import { evidenceDirectory } from '../../tests/support/artifacts.mjs';

export default defineConfig({
  testDir: '.',
  testMatch: 'fernleaf.spec.ts',
  outputDir: evidenceDirectory('fernleaf'),
  timeout: 240_000,
  workers: 1,
  use: { viewport: { width: 1440, height: 1000 }, timezoneId: 'Asia/Tokyo', actionTimeout: 30_000 },
});
