import { test, expect } from '@playwright/test'
import { error, fresh, independentSteps, newsletter, sendTime } from './agent-newsletter'
import { delegate, delegated, enable, plan, scope } from './delegation'
import { checkOutsideStop, compareOutsideCopies } from './outside-overlap'
import { switchOn } from './switch-on.flow'
import { withWorkerBuilds } from './worker-builds'

const readers = ['a', 'b', 'c', 'd'].map(name => name + '@example.test')
const manage = 'mango.segments.manage'
const inspect = 'mango.segments.preview'
const definition = (value: string) => ({
  name: 'Market bulletin', exclusions: [],
  inclusion: { version: 1, operator: 'all', predicates: [
    { sourceType: 'contact', field: 'emailStatus', comparator: 'eq', value },
  ] },
})

test('[SEG-001][EXP-001][AUD-007][AUD-005][MOVE-009][CAMP-002][CONT-013] compare silent outside copies against the frozen sample and remainder across segment changes, and against what a manager would have sent', async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (previous) return withWorkerBuilds(previous, async (site, upgrade, rollback) => {
    await upgrade()
    await verifyAssignments(site, upgrade, rollback)
  }, { readers })
  await independentSteps([
    ['Outside copies beside an approved newsletter', () => newsletter(readers, site => verifyAssignments(site))],
    ['Outside sends beside what a manager would have sent', switchOn],
  ])
})

async function verifyAssignments(site, upgrade?, rollback?) {
  await enable(site, false)
  const save = args => site.tool(manage, args, 'segments:write')
  const { segment_id, revision } = await save({ action: 'create', definition: definition('subscribed'), ...fresh() })
  const preview = () => site.tool(inspect, { segment_id }, 'segments:read')
  expect(await preview()).toMatchObject({ revision, eligible_count: 4, consent_scope_matches: true })
  const proposal = await site.draft({
    audience_id: segment_id, segment_revision: revision, subject_test: plan, tracking_enabled: true,
    body_html: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>',
    send_at: sendTime(Date.now() + 86400000).slice(0, 10) + 'T12:00',
  })
  const { campaign_id, revision_id } = proposal
  const split = { ...plan, sample: 2, remainder: 2 }
  expect(proposal).toMatchObject({ state: 'draft', audience: { id: segment_id }, subject_test: split })
  const review = await site.review(campaign_id)
  expect(review.subject_test).toMatchObject(split)
  const args = delegated(review)
  expect(error(await site.call(delegate, args, 'campaigns:send'))).toBe('insufficient_scope')
  const rows = async () => (await (await site.database('DB')).prepare(
    'SELECT id,contact_id,subject_test_variant variant,attempt_count FROM recipient_steps WHERE revision_id=? ORDER BY id'
  ).bind(revision_id).all()).results
  expect(await rows()).toEqual([])
  site.queues.hold()
  const schedule = () => site.tool(delegate, args, scope)
  const receipt = await schedule()
  expect(receipt).toMatchObject({ scheduled: true, recipients: 4, subject_test: split })
  const frozen = await rows()
  expect(frozen.map(row => row.variant).sort()).toEqual([0, 1, null, null])
  expect(frozen.every(row => row.attempt_count === 0)).toBe(true)
  const check = async () => {
    expect(await rows()).toEqual(frozen)
    expect((await site.report(campaign_id)).results).toMatchObject({ revision_id, accepted: 0,
      subject_test: { decision: null, waiting_for_winner: 2, remainder: { queued: 2 },
        variants: [{ variant: 0, queued: 1 }, { variant: 1, queued: 1 }] } })
    expect(site.marketing()).toHaveLength(0)
  }

  const copies = await test.step('Compare silent outside copies with the approved newsletter', () =>
    compareOutsideCopies(site, proposal, readers[0]))
  const edit = { action: 'edit', segment_id, revision, definition: definition('pending'), ...fresh() }
  await save(edit) // Lost reply. Inspect the surviving version before collecting the receipt.
  const changed = await preview()
  expect(changed).toMatchObject({ eligible_count: 0, definition: edit.definition })
  await check()
  await copies.checkAssignments()
  if (rollback) {
    await rollback()
    expect(await site.tools('segments:write')).toEqual([])
    await check()
    await upgrade()
  } else await site.reopen()
  expect((await save(edit)).revision).toBe(changed.revision)
  expect(await schedule()).toEqual(receipt)
  await check()
  const undo = { action: 'reverse', segment_id, revision: changed.revision, ...fresh() }
  const restored = await save(undo)
  expect(await save(undo)).toEqual(restored)
  expect(await preview()).toMatchObject({ revision: restored.revision, eligible_count: 4 })
  await check()
  // The second agent changes live membership and copies only the new
  // revision to a private issue. All four approved assignments stay frozen.
  const editor = await site.delegate('segments:read segments:write campaigns:write', { separateAgent: true })
  const proposed = await editor(inspect, { definition: edit.definition })
  const path = '/api/settings/segment-handover/' + segment_id
  const setting = await site.api(path)
  const choice = await site.api(path, 'PUT', { list: 'newsletter', revision: restored.revision,
    expectedId: setting.expectedId, decisionId: proposed.decision.id })
  const handover_id = choice.expectedId
  const shared = { segment_id, handover_id }
  const initial = (await editor(inspect, shared)).result.structuredContent
  expect(initial).toMatchObject({ revision: restored.revision, eligible_count: 4, consent_scope_matches: true })
  const changedByEditor = (await editor(manage, { ...edit, revision: initial.revision, handover_id, ...fresh() })).result.structuredContent
  const latest = (await editor(inspect, shared)).result.structuredContent
  expect(latest).toMatchObject({ revision: changedByEditor.revision, eligible_count: 0 })
  const privateDraft = (await editor('mango.issues.draft', { audience_id: segment_id, handover_id,
    segment_revision: latest.revision, subject: 'Next issue', body_html: '<p>Next week</p>', ...fresh() })).result.structuredContent
  expect(privateDraft).toMatchObject({ state: 'draft', scheduled_at: null, audience: { id: segment_id, eligible_count: 0 } })
  expect(privateDraft.campaign_id).not.toBe(campaign_id)
  await check()

  await site.optOut(readers[0])
  const reports = await test.step('Withdraw, swap and erase outside evidence after opt-out', copies.withdrawAndReplace)

  const cancel = { campaign_id, revision_id, ...fresh() }
  const stop = () => site.tool('mango.issues.cancel', cancel, 'campaigns:cancel')
  expect((await stop()).cancelled).toBe(true)
  await site.reopen()
  expect(await schedule()).toEqual(receipt)
  expect((await stop()).cancelled).toBe(true)
  await site.tick()
  expect((await site.report(campaign_id)).results.cancellation_skips).toBe(4)
  expect(await rows()).toEqual(frozen)
  expect(site.marketing()).toHaveLength(0)
  await checkOutsideStop(site, reports)
}
