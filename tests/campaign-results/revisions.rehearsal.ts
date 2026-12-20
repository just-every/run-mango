import { test, expect } from '@playwright/test'
import { commit, fresh } from './agent-newsletter'
import { delegate, delegated, enable, experiment, scope } from './delegation'
import { withWorkerBuilds } from './worker-builds'

test('[RESULT-001][SEND-008] .27 and the candidate retain a cancelled sample, decisions and late evidence', async () => {
  const parent = process.env.MANGO_PREVIOUS_DIST
  if (!parent) throw new Error('Set MANGO_PREVIOUS_DIST to the unmodified v0.5.27 dist')
  await withWorkerBuilds(parent, async (site, upgrade, rollback) => {
    await enable(site)
    const automatic = { id: 'all', class: '*', do: 'autonomous' }
    await site.policy([automatic, { id: 'watch', class: 'external', do: 'review' }])
    const original = await experiment(site, 5)
    const { campaign_id, revision_id } = original
    const report = () => site.tool('mango.newsletter.report', { campaign_id }, 'reports:read')
    const args = delegated(original)
    site.queues.hold()
    const call = await site.call(delegate, args, scope)
    const receipt = call.result.structuredContent
    expect(receipt).toMatchObject({ scheduled: true, review_mode: 'retrospective' })
    const review = call.result._meta['com.runeditrun/review'].id
    const db = await site.database('DB')
    const { results: sample } = await db.prepare(`SELECT destination FROM recipient_steps
      WHERE campaign_id=? AND revision_id=? AND subject_test_variant IS NOT NULL ORDER BY subject_test_variant`)
      .bind(campaign_id, revision_id).all()
    expect(sample).toHaveLength(2)
    site.edge.loseResponseFor(sample[0].destination)
    site.edge.omitMessageIdFor(sample[1].destination)
    const before = site.edge.behavior.attempts.length
    site.queues.release()
    await site.tick()
    await expect.poll(async () => (await site.report(campaign_id)).results, { timeout: 20000 })
      .toMatchObject({ accepted_handoff_unknown: 1, handoff_unknown: 2, queued: 2 })
    const sends = sample.map(row => site.marketing().find(send => send.to === row.destination))
    expect((await site.tool('mango.issues.cancel', { campaign_id, revision_id, ...fresh() }, 'campaigns:cancel')).cancelled).toBe(true)
    await site.control('/agents/api/reviews/' + review + '/reviewed')
    expect((await report()).revision_history).toBeUndefined()
    await upgrade()
    const history = async () => (await report()).revision_history.rows
    const stopped = { revision_id, active: true, recipients: 4, attempted: 2, attempts: 2, queued: 0, cancellation_skips: 2 }
    expect(await history()).toMatchObject([{ ...stopped, handoff_unknown: 2, accepted: 1, accepted_handoff_unknown: 1,
      delivered: 0, last_delivered_at: null, subject_test: { selected_variant: null,
        sample: { recipients: 2, attempted: 2, accepted: 1, handoff_unknown: 2 },
        variants: [{ variant: 0, accepted: 0, handoff_unknown: 1 }, { variant: 1, accepted_handoff_unknown: 1 }],
        remainder: { recipients: 2, attempted: 0, cancellation_skips: 2 } } }])
    await site.notify(sends[0], ['delivered', 'delivered'])
    expect(await history()).toMatchObject([{ ...stopped, accepted: 1, delivered_without_recorded_acceptance: 1,
      last_delivered_at: new Date(Math.floor(sends[0].at / 1000) * 1000).toISOString() }])
    for (const send of sends) await site.notify(send, ['processed', 'processed'])
    const settled = { ...stopped, accepted: 2, delivered: 1, handoff_unknown: 0, delivered_without_recorded_acceptance: 0 }
    expect(await history()).toMatchObject([settled])

    await site.policy([automatic, { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    const pending = await site.send(commit(await site.draft()))
    const rejected = (await site.decide(pending, 'reject')).body.approval
    expect(rejected.state).toBe('rejected')
    const decisions = async () => {
      expect((await site.person('/agents/api/approvals')).approvals).toContainEqual(expect.objectContaining({ id: rejected.id, state: 'rejected' }))
      expect((await site.person('/agents/api/reviews')).reviews).toContainEqual(expect.objectContaining({ id: review, state: 'reviewed' }))
    }
    await decisions()
    const frozen = async () => (await (await site.database('DB')).prepare(`SELECT id, idempotency_key,
      provider_message_id, subject_test_variant, attempt_count FROM recipient_steps WHERE revision_id=? ORDER BY id`)
      .bind(revision_id).all()).results
    const originalRows = await frozen()
    expect(originalRows).toHaveLength(4)
    await rollback()
    await decisions()
    expect((await report()).revision_history).toBeUndefined()
    expect((await site.report(campaign_id)).results).toMatchObject({ revision_id, accepted: 2, delivered: 1, cancellation_skips: 2 })
    await site.notify(sends[1], ['delivered', 'delivered'])
    await site.tick()
    await upgrade()
    await decisions()
    await site.notify(sends[1], ['delivered'])
    await site.tick()
    expect(await history()).toMatchObject([{ ...settled, delivered: 2 }])
    expect(JSON.stringify(await frozen()) === JSON.stringify(originalRows)).toBe(true)
    expect(site.edge.behavior.attempts.length - before).toBe(2)
  })
})
