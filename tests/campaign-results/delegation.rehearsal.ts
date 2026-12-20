import { test, expect } from '@playwright/test'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { scratchDirectory } from '../support/artifacts.mjs'
import { commit, error, newsletter, schedule, sendScope } from './agent-newsletter'
import { delegate, delegated, enable, experiment, scope } from './delegation'

test('[SEND-001] upgrade keeps the old review held and reversal cannot release a delegated send', async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (!previous) throw new Error('Set MANGO_PREVIOUS_DIST to the built pages dist')
  const scratch = scratchDirectory('delegation')
  await mkdir(scratch, { recursive: true })
  const stage = await mkdtemp(join(scratch, 'dist-'))
  const install = (build: string) => cp(build, stage, { recursive: true })
  try {
    await install('dist')
    await install(previous)
    const wrangler = relative(process.cwd(), join(stage, 'server/wrangler.json'))
    const config = JSON.parse(await readFile(wrangler, 'utf8'))
    for (const db of config.d1_databases) db.migrations_dir = resolve('dist/server', db.migrations_dir)
    await writeFile(wrangler, JSON.stringify(config))
    await newsletter(['a','b','c','d'].map(name => name + '@example.test'), async site => {
      const names = async grant => (await site.tools(grant)).map(tool => tool.name)
      const grants = sendScope + ' ' + scope
      const old = await experiment(site)
      expect(await names(grants)).toEqual([schedule])
      expect(await names(scope)).toEqual([])
      expect(await site.status(schedule, commit(old), scope)).toBe(403)
      expect(old).toMatchObject({ ready_to_approve: true, ready_to_schedule: false })
      expect(error(await site.send(commit(old)))).toBe('invalid_arguments')
      await site.policy([{ id: 'all', class: '*', do: 'autonomous' }, { id: 'watch', class: 'external', do: 'review' }])
      const plain = await site.draft()
      const held = await site.send(commit(plain))
      const mark = held.result._meta['com.runeditrun/review'].id
      expect(held.result.structuredContent.delivery).toBe('awaiting_review')
      const separate = enabled => site.api('/api/settings/campaign-approval', 'PUT', { enabled })
      await separate(true)
      expect(await names(grants)).toEqual([schedule])
      await install('dist')
      await site.reopen()
      expect(await names(grants)).toEqual([])
      await separate(false)
      expect(await names(grants)).toEqual([schedule])
      await enable(site)
      expect(await names(grants)).toEqual([delegate, schedule])
      expect(await names(scope)).toEqual([delegate])
      expect(await names(sendScope)).toEqual([schedule])
      await site.tick()
      expect((await site.report(plain.campaign_id)).results).toMatchObject({ held: 4, review_mode: 'pre_send' })
      const current = await site.review(old.campaign_id)
      expect(current.ready_to_schedule).toBe(true)
      site.queues.hold()
      const args = delegated(current)
      expect((await site.tool(delegate, args, scope)).delivery).toBe('queued')
      await install(previous)
      await site.reopen()
      expect(await names(grants)).toEqual([schedule])
      expect(error(await site.call(delegate, args, scope))).toBe('tool_not_found')
      site.queues.release()
      await site.tick()
      await expect.poll(async () => (await site.report(old.campaign_id)).results.held).toBe(4)
      await expect.poll(async () => (await site.owner(old.campaign_id)).results.steps[0].pauses, { timeout: 20000 })
        .toContainEqual(expect.objectContaining({ reason: 'agent-authority', resumedAt: null }))
      expect(site.marketing()).toHaveLength(0)
      await install('dist')
      await site.reopen()
      expect(await names(grants)).toEqual([delegate, schedule])
      await site.api('/api/campaigns/' + old.campaign_id + '/cancel', 'POST', {})
      await site.control('/agents/api/reviews/' + mark + '/reviewed')
      await site.tick()
      await expect.poll(async () => (await site.report(plain.campaign_id)).results.accepted, { timeout: 20000 }).toBe(4)
      expect((await site.tool(delegate, args, scope)).scheduled).toBe(true)
      expect((await site.report(old.campaign_id)).results).toMatchObject({ accepted: 0, skipped: 4 })
      expect(site.marketing()).toHaveLength(4)
    }, { wrangler })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
})
