import { defineConfig } from '@playwright/test'
import { evidenceDirectory } from '../support/artifacts.mjs'
import campaigns from './playwright.config.js'

// Requires a second production build. See VERIFYING.md.
export default defineConfig({ ...campaigns, testMatch: 'delegation.rehearsal.ts',
  outputDir: evidenceDirectory('delegation') })
