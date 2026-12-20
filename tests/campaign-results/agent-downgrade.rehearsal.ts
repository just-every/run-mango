import { test, expect } from '@playwright/test'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { scratchDirectory } from '../support/artifacts.mjs'
import { commit, newsletter, schedule } from './agent-newsletter'

// Miniflare retains the module path list across rebinds. Stage both sets of
// hashed chunks, then switch the entry and any common files byte for byte.
// Neither real build is modified. The same D1, bindings and queues stay live.
test('[SEND-008] a reporting-only Worker cannot retry or take over a partly sent agent issue', async () => {
  const reporting = process.env.MANGO_REPORTING_DIST
  if (!reporting) throw new Error('Set MANGO_REPORTING_DIST to the built reporting baseline (see VERIFYING.md).')
  const scratch = scratchDirectory('campaign-downgrade')
  await mkdir(scratch, { recursive: true })
  const stage = await mkdtemp(join(scratch, 'dist-'))
  const install = (build: string) => cp(build, stage, { recursive: true })
  try {
    await install(reporting)
    await install('dist')
    const wrangler = relative(process.cwd(), join(stage, 'server/wrangler.json'))
    const config = JSON.parse(await readFile(wrangler, 'utf8'))
    for (const db of config.d1_databases) db.migrations_dir = resolve('dist/server', db.migrations_dir)
    await writeFile(wrangler, JSON.stringify(config))
    await newsletter(['east@example.test', 'west@example.test'], async site => {
      const hasSchedule = async () => (await site.tools()).some(tool => tool.name === schedule)
      expect(await hasSchedule()).toBe(true)
      const draft = await site.draft()
      const { campaign_id, revision_id } = draft
      const base = '/api/campaigns/' + campaign_id
      const args = commit(await site.review(campaign_id))
      site.queues.hold()
      const receipt = (await site.send(args)).result.structuredContent
      expect(receipt).toMatchObject({ scheduled: true, recipients: 2 })
      const before = site.edge.behavior.attempts.length
      const release = site.edge.behavior.holdMarketingResponse()
      try {
        site.queues.release()
        await expect.poll(() => site.marketing().length, { timeout: 20000 }).toBe(1)
        await site.api(base + '/pause', 'POST', {})
      } finally {
        release()
      }
      await expect.poll(async () => (await site.report(campaign_id)).results).toMatchObject({
        revision_id, queued: 1, held: 1, accepted: 1, handoff_unknown: 0,
      })
      const comparison = async () => (await site.tool('mango.issues.eligibility', { campaign_id, revision_id }, 'reports:eligibility')).evidence
      const partial = await site.evidence(draft)
      expect(await comparison()).toEqual(partial)
      expect(partial).toMatchObject({ atApproval: 2, steps: [{ recordedAcceptances: 1, pending: 1, unknown: 1 }] })

      // Negative drill only. In operation, cancel the remainder on the aware
      // Worker first. Force old code to actually encounter a due recipient.
      await install(reporting)
      await site.reopen()
      expect(await hasSchedule()).toBe(false)
      expect((await site.tools()).map(tool => tool.name)).not.toContain('mango.issues.eligibility')
      expect(await site.evidence(draft)).toEqual(partial)
      await site.api(base + '/resume', 'POST', {})
      await site.tick()
      const db = await site.database('DB')
      await expect.poll(() => db.prepare(`SELECT last_error_code,attempt_count FROM recipient_steps
        WHERE revision_id=? AND transport_disposition='queued'`).bind(revision_id).first(), { timeout: 20000 })
        .toEqual({ last_error_code: 'sender-approval-required', attempt_count: 0 })
      for (const action of ['approve', 'reapprove']) {
        const result = await site.control(base + '/' + action, { revisionId: revision_id, idempotencyKey: crypto.randomUUID() }, 409)
        expect(result.error).toBe('approval_conflict')
      }
      expect((await site.owner(campaign_id)).attribution.revisionApprover).toBeNull()
      expect((await site.report(campaign_id)).results).toMatchObject({ revision_id, accepted: 1, delivered: 0 })
      await site.api(base + '/cancel', 'POST', {})
      await site.tick()
      const cancelled = await site.evidence(draft)
      expect(cancelled).toMatchObject({ atApproval: 2, steps: [{ recordedAcceptances: 1, pending: 0,
        atDispatch: null, checked: 1, unknown: 1 }] })

      await install('dist')
      await site.reopen()
      expect(await hasSchedule()).toBe(true)
      expect((await site.send(args)).result.structuredContent).toEqual(receipt)
      await site.tick()
      expect(await site.report(campaign_id)).toMatchObject({ state: 'cancelled',
        results: { revision_id, accepted: 1, skipped: 1, queued: 0, handoff_unknown: 0 } })
      expect(await site.evidence(draft)).toEqual(cancelled)
      expect(await comparison()).toEqual(cancelled)
      expect(site.edge.behavior.attempts.length - before).toBe(1)
    }, { wrangler })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
})
