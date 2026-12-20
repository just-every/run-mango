import { defineConfig } from '@playwright/test'
import { evidenceDirectory } from '../support/artifacts.mjs'
import campaigns from './playwright.config.js'

export default defineConfig({ ...campaigns, testMatch: 'subject-draft.rehearsal.ts',
  outputDir: evidenceDirectory('subject-draft') })
