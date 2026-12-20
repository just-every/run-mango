import { test, expect } from '@playwright/test'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { scratchDirectory } from '../support/artifacts.mjs'
import { decodeProviderReference } from '../../src/core/shared/provider-reference'
import { commit, error, fresh, newsletter, schedule, sendScope } from './agent-newsletter'
import { delegate, delegated, enable, experiment, scope } from './delegation'

// The released .26 door lists the full registry regardless of scope.
// It still enforces the scope at invocation. Pages was an intermediate build.
async function withWorkers(journey) {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (!previous) throw new Error('Set MANGO_PREVIOUS_DIST to the built v0.5.26 dist')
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
      const surface = JSON.parse(await readFile('agent-surface.json', 'utf8'))
      const previousTools = surface.tools.map(tool => tool.name).filter(name => name !== delegate).sort()
      const switchTo = async build => {
        await install(build)
        await site.reopen()
      }
      await journey(site, () => switchTo('dist'), () => switchTo(previous), previousTools)
    }, { wrangler })
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

test('[SEND-001] upgrade keeps the old review held and reversal cannot release a delegated send', async () => {
  await withWorkers(async (site, upgrade, rollback, previousTools) => {
    const names = async grant => (await site.tools(grant)).map(tool => tool.name)
    const grants = sendScope + ' ' + scope
    const old = await experiment(site)
    expect(await names(grants)).toEqual(previousTools)
    expect(await names(scope)).toEqual(previousTools)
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
    expect(await names(grants)).toEqual(previousTools)
    await upgrade()
    expect(await names(grants)).toEqual([])
    await separate(false)
    expect(await names(grants)).toEqual([schedule])
    expect(await names(scope)).toEqual([])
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
    // Negative drill only. Never switch a live installation with work pending.
    await rollback()
    expect(await names(grants)).toEqual(previousTools)
    expect(error(await site.call(delegate, args, scope))).toBe('tool_not_found')
    site.queues.release()
    await site.tick()
    await expect.poll(async () => (await site.report(old.campaign_id)).results.held).toBe(4)
    await expect.poll(async () => (await site.owner(old.campaign_id)).results.steps[0].pauses, { timeout: 20000 })
      .toContainEqual(expect.objectContaining({ reason: 'agent-authority', resumedAt: null }))
    expect(site.marketing()).toHaveLength(0)
    await upgrade()
    expect(await names(grants)).toEqual([delegate, schedule])
    await site.api('/api/campaigns/' + old.campaign_id + '/cancel', 'POST', {})
    await site.control('/agents/api/reviews/' + mark + '/reviewed')
    await site.tick()
    await expect.poll(async () => (await site.report(plain.campaign_id)).results.accepted, { timeout: 20000 }).toBe(4)
    expect((await site.tool(delegate, args, scope)).scheduled).toBe(true)
    expect((await site.report(old.campaign_id)).results).toMatchObject({ accepted: 0, skipped: 4 })
    expect(site.marketing()).toHaveLength(4)
  })
})

test('[SEND-008][CAMP-009] cancel and reconcile the original sample before returning to .26', async () => {
  await withWorkers(async (site, upgrade, rollback, previousTools) => {
    const draft = await experiment(site, 5)
    await upgrade()
    await enable(site, false)
    const { campaign_id, revision_id } = draft
    const ids = { campaign_id, revision_id }
    const args = delegated(await site.review(campaign_id))
    site.queues.hold()
    const receipt = await site.tool(delegate, args, scope)
    expect(receipt).toMatchObject({ ...ids, scheduled: true, recipients: 4 })
    const db = await site.database('DB')
    const { results: sample } = await db.prepare(`SELECT id, idempotency_key, destination FROM recipient_steps
      WHERE campaign_id=? AND revision_id=? AND subject_test_variant IS NOT NULL ORDER BY subject_test_variant`)
      .bind(campaign_id, revision_id).all()
    expect(sample).toHaveLength(2)
    const [paced, accepted] = sample
    site.edge.behavior.refuse(paced.destination, 429, 1, 1)
    site.edge.omitMessageIdFor(accepted.destination)
    const before = site.edge.behavior.attempts.length
    const results = async () => (await site.report(campaign_id)).results
    site.queues.release()
    // A local pacing deferral also counts as held. Wait for the actual 429.
    const statuses = () => site.edge.behavior.attempts.slice(before).map(row => row.status).sort()
    await expect.poll(statuses, { timeout: 20000 }).toEqual([202, 429])
    await expect.poll(results, { timeout: 20000 }).toMatchObject({
      accepted: 1, accepted_handoff_unknown: 1, queued: 3, held: 1,
    })
    const [send] = site.marketing()
    expect(decodeProviderReference(send.body.custom_args.mango_handoff_key) === accepted.idempotency_key).toBe(true)
    expect(decodeProviderReference(send.body.custom_args.mango_recipient_step) === accepted.id).toBe(true)
    const retry = await db.prepare('SELECT next_attempt_at, last_error_code FROM recipient_steps WHERE id=?').bind(paced.id).first()
    expect(retry.last_error_code).toBe('provider_rate_limited')
    expect(retry.next_attempt_at).toBeGreaterThan(0)
    const cancel = { ...ids, ...fresh() }
    expect((await site.tool('mango.issues.cancel', cancel, 'campaigns:cancel')).cancelled).toBe(true)
    expect(await results()).toMatchObject({ cancellation_skips: 3, handoff_unknown: 1 })

    // Populate the legacy race on this synthetic store only. Before .26 a
    // definite refusal could put the same retry back after cancellation.
    const legacy = await db.prepare(`UPDATE recipient_steps SET transport_disposition='queued',
      skip_reason=NULL, terminal_at=NULL, next_attempt_at=? WHERE id=? AND revision_id=?
      AND skip_reason='campaign-cancelled' AND attempt_count=1 AND handoff_started_at IS NULL`)
      .bind(retry.next_attempt_at, paced.id, revision_id).run()
    expect(legacy.meta.changes).toBe(1)
    expect(await results()).toMatchObject({ queued: 1, cancellation_skips: 2 })
    await site.tick()
    expect(await results()).toMatchObject({ queued: 0, cancellation_skips: 3, handoff_unknown: 1 })
    await site.notify(send, ['processed', 'delivered'])
    const settled = { revision_id, accepted: 1, delivered: 1, queued: 0, handoff_unknown: 0, cancellation_skips: 3 }
    expect(await results()).toMatchObject(settled)
    const evidence = () => site.evidence(ids)
    const comparison = await evidence()
    expect(comparison.steps[0]).toMatchObject({ checked: 2, pending: 0, recordedAcceptances: 1 })
    const identities = async () => (await (await site.database('DB')).prepare(`SELECT id, idempotency_key,
      subject_test_variant, provider_message_id, attempt_count, transport_disposition FROM recipient_steps
      WHERE campaign_id=? AND revision_id=? ORDER BY id`).bind(campaign_id, revision_id).all()).results
    const frozen = await identities()
    expect(frozen).toHaveLength(4)
    await enable(site, false, false)
    await rollback()
    expect((await site.tools(scope)).map(tool => tool.name)).toEqual(previousTools)
    await site.tick()
    await site.notify(send, ['processed', 'delivered'])
    expect(await site.report(campaign_id)).toMatchObject({ state: 'cancelled', results: settled })
    expect(await evidence()).toEqual(comparison)
    expect(JSON.stringify(await identities()) === JSON.stringify(frozen)).toBe(true)
    await upgrade()
    expect(await site.tool(delegate, args, scope)).toEqual(receipt)
    await site.tick()
    expect(await results()).toMatchObject({ ...settled, subject_test: { decision: null, waiting_for_winner: 0 } })
    expect(statuses()).toEqual([202, 429])
  })
})
