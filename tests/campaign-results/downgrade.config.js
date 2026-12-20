import { defineConfig } from '@playwright/test'
import { evidenceDirectory } from '../support/artifacts.mjs'
import campaigns from './playwright.config.js'

// Requires a second production build. See VERIFYING.md.
export default defineConfig({ ...campaigns, testMatch: 'agent-downgrade.rehearsal.ts',
  outputDir: evidenceDirectory('campaign-downgrade') })
