import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig } from '@playwright/test'
import { evidenceDirectory, scratchDirectory } from '../support/artifacts.mjs'
import campaigns from './playwright.config.js'

// Five working days pass in about eight minutes, mostly queue retries. Node and the built Worker, with
// its database, read one shifted wall clock. Linux and a C compiler only.
if (!process.env.WEEK_CLOCK) {
  const directory = scratchDirectory('week')
  mkdirSync(directory, { recursive: true })
  const library = join(directory, 'clock.so')
  execFileSync('cc', ['-shared', '-fPIC', '-O2', '-o', library, new URL('./week/clock.c', import.meta.url).pathname])
  process.env.WEEK_CLOCK = join(directory, 'shift')
  writeFileSync(process.env.WEEK_CLOCK, Buffer.alloc(8))
  process.env.LD_PRELOAD = library
}
export default defineConfig({ ...campaigns, testMatch: 'week.rehearsal.ts', timeout: 600000,
  outputDir: evidenceDirectory('week') })
