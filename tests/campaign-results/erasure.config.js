import { defineConfig } from '@playwright/test'
import { evidenceDirectory } from '../support/artifacts.mjs'
import campaigns from './playwright.config.js'

// Requires the retained parent build. See VERIFYING.md.
export default defineConfig({ ...campaigns, testMatch: ['erasure.rehearsal.ts', 'erasure-pages.rehearsal.ts'],
  outputDir: evidenceDirectory('erasure') })
