import { test, expect } from '@playwright/test'
import { decodeProviderReference } from '../../src/core/shared/provider-reference'
import { commit, error, fresh, newsletter, schedule, sendScope } from './agent-newsletter'
import { delegate, delegated, enable, experiment, plan, scope } from './delegation'

const readers = ['a', 'b', 'c', 'd'].map(id => id + '@example.test')
const cancel = 'mango.issues.cancel'
const automatic = { id: 'all', class: '*', do: 'autonomous' }

test('[EXP-001][SURFACE-005] a narrower grant, changed tracking or withdrawn delegation cannot release a pending test', async () => {
  await newsletter(readers, async site => {
    await enable(site)
    const original = await experiment(site)
    const { campaign_id } = original
    const list = async grant => (await site.tools(grant)).map(tool => tool.name)
    const both = sendScope + ' ' + scope
    expect(await list(both)).toEqual([delegate, schedule])
    expect(await list(sendScope)).toEqual([schedule])
    expect(error(await site.send(commit(original)))).toBe('invalid_arguments')
    await site.policy([automatic, { id: 'hold', class: 'external', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    const args = delegated(original)
    const held = await site.call(delegate, args, both)
    expect(held.result.resultType).toBe('input_required')
    expect(error(await site.call(delegate, args, sendScope))).toBe('insufficient_scope')
    expect((await site.review(campaign_id)).authority.pending_approvals).toBe(1)
    await site.api('/api/insights/open-tracking', 'PUT', { enabled: true })
    expect((await site.decide(held)).body.approval).toMatchObject({ state: 'refused', code: 'approval_evidence_changed' })
    const reviewed = await site.review(campaign_id)
    expect(reviewed.open_tracking_enabled).toBe(true)
    const pending = await site.call(delegate, delegated(reviewed), scope)
    expect(pending.result.resultType).toBe('input_required')
    await enable(site, false, false)
    await site.reopen()
    expect(await list(both)).toEqual([schedule])
    await enable(site)
    expect(await list(both)).toEqual([delegate, schedule])
    expect((await site.decide(pending)).body.approval).toMatchObject({ state: 'refused', code: 'approval_evidence_changed' })
    expect((await site.report(campaign_id)).state).toBe('draft')
    expect(site.marketing()).toHaveLength(0)
  })
})

for (const minutes of [1, 3]) {
  test(`[EXP-001][CAMP-009] a late 429 after cancellation with a ${minutes}-minute sample`, async () => {
    await newsletter(readers, async site => {
      await enable(site, false)
      const current = await experiment(site, minutes)
      const { campaign_id, revision_id } = current
      const args = delegated(current)
      const stop = { campaign_id, revision_id, ...fresh() }
      const results = async () => (await site.report(campaign_id)).results
      const { behavior } = site.edge
      const before = behavior.attempts.length
      for (const reader of readers) behavior.refuse(reader, 429, 1, 1)
      const release = behavior.holdMarketingResponse()
      let receipt
      try {
        receipt = await site.tool(delegate, args, scope)
        expect(receipt.scheduled).toBe(true)
        await site.tick()
        await expect.poll(() => behavior.attempts.length - before, { timeout: 20000 }).toBe(1)
        expect(await site.status(cancel, stop, scope)).toBe(403)
        expect((await site.tool(cancel, stop, 'campaigns:cancel')).cancelled).toBe(true)
        expect(await results()).toMatchObject({ handoff_unknown: 1, cancellation_skips: 3 })
      } finally {
        release()
      }
      // The first retry is due in 60 seconds. If that is already outside
      // the sample window, it is a final failure, never a cancelled retry.
      const terminal = minutes === 1
      const attempt = behavior.attempts[before]
      const db = await site.database('DB')
      const { variant } = await db.prepare(`SELECT subject_test_variant variant FROM recipient_steps
        WHERE campaign_id=? AND revision_id=? AND destination=?`).bind(campaign_id, revision_id, attempt.to).first()
      expect([0, 1]).toContain(variant)
      const settled = { revision_id, queued: 0, accepted: 0, handoff_unknown: 0,
        failed: terminal ? 1 : 0, cancellation_skips: terminal ? 3 : 4,
        subject_test: { decision: null, waiting_for_winner: 0, remainder: { cancellation_skips: 2 },
          variants: [0, 1].map(index => ({ variant: index, cancellation_skips: terminal && variant === index ? 0 : 1,
            failed: terminal && variant === index ? 1 : 0 })) } }
      await expect.poll(results).toMatchObject(settled)
      await site.reopen()
      expect(await site.tool(delegate, args, scope)).toEqual(receipt)
      expect((await site.tool(cancel, stop, 'campaigns:cancel')).cancelled).toBe(true)
      await site.tick()
      expect(await results()).toMatchObject(settled)
      const { revision_history } = await site.tool('mango.newsletter.report', { campaign_id }, 'reports:read')
      expect(revision_history.rows).toMatchObject([{ attempted: 1, attempts: 1, first_attempt_at: expect.any(String),
        last_handoff_started_at: null, accepted: 0, failed: settled.failed, cancellation_skips: settled.cancellation_skips }])
      expect(behavior.attempts.slice(before).map(row => row.status)).toEqual([429])
      expect(site.marketing()).toHaveLength(0)
    })
  })
}

test('[EXP-001][SEND-008] late evidence follows sample identities after cancellation without dispatching the remainder', async () => {
  await newsletter(readers, async site => {
    await enable(site)
    const current = await experiment(site)
    const { campaign_id, revision_id } = current
    const ids = { campaign_id, revision_id }
    const args = delegated(current)
    const results = async () => (await site.report(campaign_id)).results
    const evidence = async () => (await site.tool('mango.issues.eligibility', ids, 'reports:eligibility')).evidence
    site.queues.hold()
    const receipt = await site.tool(delegate, args, scope)
    expect(receipt).toMatchObject({ ...ids, recipients: 4, scheduled: true })
    const db = await site.database('DB')
    // The sample is randomized. Route only these frozen test assignments to the two edge failures.
    const { results: sample } = await db.prepare(`SELECT id, idempotency_key, destination FROM recipient_steps
      WHERE campaign_id=? AND revision_id=? AND subject_test_variant IS NOT NULL
      ORDER BY subject_test_variant`).bind(campaign_id, revision_id).all()
    expect(sample.length).toBe(2)
    site.edge.loseResponseFor(sample[0].destination)
    site.edge.omitMessageIdFor(sample[1].destination)
    const before = site.edge.behavior.attempts.length
    site.queues.release()
    await site.tick()
    await expect.poll(results, { timeout: 20000 }).toMatchObject({ accepted: 1, handoff_unknown: 2, queued: 2,
      accepted_handoff_unknown: 1, subject_test: { waiting_for_winner: 2, variants: [
        { variant: 0, accepted: 0, handoff_unknown: 1 }, { variant: 1, accepted: 1, accepted_handoff_unknown: 1 },
      ] } })
    const comparison = async () => (await site.tool('mango.issues.compare', { revisions: [ids] }, 'reports:comparison')).revisions[0]
    await expect.poll(comparison).toMatchObject({ subject_test: {
      sample: { attempts: 2, unknown_outcomes: 2, handoff_unknown: 2, accepted_recipients: 1, refusals: 0 },
      variants: [{ variant: 0, handoff_unknown: 1, accepted_unknown: 0 }, { variant: 1, handoff_unknown: 1, accepted_unknown: 1 }],
      remainder: { frozen: 2, checked: 0, attempts: 0, eligible_at_first_check: null },
    } })
    const sends = sample.map((row, index) => {
      const send = site.marketing().find(s => s.to === row.destination)
      expect(send.body.subject).toBe(plan.subjects[index])
      const tags = send.body.custom_args
      expect(decodeProviderReference(tags.mango_handoff_key) === row.idempotency_key).toBe(true)
      expect(decodeProviderReference(tags.mango_recipient_step) === row.id).toBe(true)
      return send
    })
    expect((await site.tool(cancel, { ...ids, ...fresh() }, 'campaigns:cancel')).cancelled).toBe(true)
    await site.reopen()
    await site.notify(sends[0], ['delivered', 'delivered'])
    const stopped = { revision_id, cancellation_skips: 2, queued: 0, delivered: 1 }
    expect(await results()).toMatchObject({ ...stopped, delivered_without_recorded_acceptance: 1, accepted: 1,
      subject_test: { decision: null, remainder: { cancellation_skips: 2 },
        variants: [{ delivered_without_recorded_acceptance: 1 }, { accepted_handoff_unknown: 1 }] } })
    expect(await evidence()).toMatchObject({ campaignId: campaign_id, revisionId: revision_id, atApproval: 4,
      steps: [{ pending: 1, recordedAcceptances: 1, checked: 2, unknown: 2 }] })
    for (const send of sends) await site.notify(send, ['processed', 'processed'])
    await site.reopen()
    await site.tick()
    expect(await site.tool(delegate, args, scope)).toEqual(receipt)
    const final = await results()
    expect(final).toMatchObject({ ...stopped, accepted: 2, handoff_unknown: 0, delivered_without_recorded_acceptance: 0,
      subject_test: { decision: null, waiting_for_winner: 0, variants: [
        { accepted: 1, delivered: 1 }, { accepted: 1, delivered: 0, accepted_handoff_unknown: 0 },
      ] } })
    expect((await evidence()).steps[0]).toMatchObject({ pending: 0, recordedAcceptances: 2 })
    expect(await comparison()).toMatchObject({ subject_test: {
      sample: { attempts: 2, accepted_recipients: 2, handoff_unknown: 0, delivered: 1 },
      remainder: { skipped: 2, attempts: 0, eligible_at_first_check: null },
    } })
    expect(sample.some(row => Object.values(row).some(value => JSON.stringify(final).includes(String(value))))).toBe(false)
    expect(site.edge.behavior.attempts.length - before).toBe(2)
  })
})
