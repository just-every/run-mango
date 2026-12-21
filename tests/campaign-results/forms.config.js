import { defineConfig } from '@playwright/test'
import { evidenceDirectory } from '../support/artifacts.mjs'
import campaigns from './playwright.config.js'

export default defineConfig({ ...campaigns, testMatch: 'forms.rehearsal.ts', outputDir: evidenceDirectory('forms-return') })
