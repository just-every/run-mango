import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { sender } from '../go-live/harness'
import { commit, error, fresh, independentSteps, newsletter, schedule, sendScope } from './agent-newsletter'
import { delegate, delegated, enable, experiment, plan, scope } from './delegation'

const readers = ['first', 'second', 'third', 'fourth'].map(name => name + '@example.test')
const automatic = { id: 'all', class: '*', do: 'autonomous' }
const review = { id: 'watch', class: 'external', do: 'review' }
const untilCutoff = cutoff => wait(Math.max(1, Date.parse(cutoff) - Date.now() + 300))

test('[EXP-001][SURFACE-005] exact test, retrospective review, click winner and remainder survive replay and restart', async () => {
  await newsletter(readers, async site => {
    const original = await experiment(site)
    const { campaign_id, revision_id } = original
    const results = async () => (await site.report(campaign_id)).results
    expect(original).toMatchObject({ ready_to_approve: true, ready_to_schedule: false,
      subject_test: { ...plan, sample: 2, remainder: 2 }, blockers: [{ check: 'delegation_disabled' }] })
    expect((await site.tool(delegate, delegated(original), scope)).scheduled).toBe(false)
    await enable(site)
    await site.policy([automatic, review])
    const current = await site.review(campaign_id)
    expect(current).toMatchObject({ ready_to_schedule: true, authority: { scope_present: false, required_scope: scope,
      disposition: 'review', review_mode: 'retrospective', reserved: false } })
    expect(error(await site.send(commit(current)))).toBe('invalid_arguments')
    const args = delegated(current)
    expect(await site.status(delegate, args, sendScope)).toBe(403)
    expect(error(await site.call(delegate, delegated(original), scope))).toBe('approval_evidence_changed')
    site.queues.hold()
    const answer = await site.call(delegate, args, scope)
    expect(error(answer)).toBeUndefined()
    expect(answer.decision.classes[1].facts.measure).toBe(4)
    const receipt = answer.result.structuredContent
    expect(receipt).toMatchObject({ campaign_id, revision_id, audience_id: current.audience.id,
      sender_name: sender.displayName, tracking_enabled: true, open_tracking_enabled: false,
      subject_test: { ...plan, sample: 2, remainder: 2 }, scheduled: true, recipients: 4,
      delivery: 'queued', review_mode: 'retrospective' })
    expect(await site.tool(delegate, args, scope)).toEqual(receipt)
    expect(error(await site.call(delegate, { ...args, ...fresh() }, scope))).toBe('approval_evidence_changed')
    const id = answer.result._meta['com.runeditrun/review'].id
    expect((await site.person('/agents/api/reviews')).reviews).toContainEqual(expect.objectContaining({ id, state: 'open' }))
    const before = await results()
    expect(before).toMatchObject({ revision_id, held: 0, queued: 4, review_state: 'open', review_mode: 'retrospective',
      subject_test: { decision: null, waiting_for_winner: 2, variants: [{ variant: 0, queued: 1 }, { variant: 1, queued: 1 }] } })
    const attempts = site.edge.behavior.attempts.length
    site.queues.release()
    await site.tick()
    await expect.poll(results, { timeout: 20000 }).toMatchObject({ accepted: 2, queued: 2, held: 0 })
    expect(site.marketing().map(row => row.body.subject).sort()).toEqual(plan.subjects)
    const winner = site.marketing().find(row => row.body.subject === plan.subjects[1])
    const html = winner.body.content.find(part => part.type === 'text/html').value
    const link = html.match(/href="(https:\/\/[^" ]+\/l\/[^" ]+)"/)[1]
    for (const agent of ['Mozilla/5.0', 'Mozilla/5.0']) {
      const click = await site.request(link, { headers: { 'User-Agent': agent } })
      expect(click.status).toBe(302)
      await click.body?.cancel()
    }
    const untouched = readers.filter(email => !site.marketing().some(row => row.to === email))
    await site.optOut(untouched[0])
    await site.reopen()
    await untilCutoff(before.subject_test.cutoff)
    await site.tick()
    const decision = { reason: 'winner', variant: 1, counts: [
      { variant: 0, accepted: 1, clicked: 0 }, { variant: 1, accepted: 1, clicked: 1 },
    ] }
    await expect.poll(results, { timeout: 20000 }).toMatchObject({ accepted: 3, skipped: 1, queued: 0, review_state: 'open',
      subject_test: { decision, waiting_for_winner: 0, remainder: { accepted: 1, skipped: 1 } } })
    const { revision_history } = await site.tool('mango.newsletter.report', { campaign_id }, 'reports:read')
    expect(revision_history.rows).toMatchObject([{ revision_id, recipients: 4, attempted: 3, accepted: 3, clicked: 1,
      subject_test: { cutoff: before.subject_test.cutoff, selected_variant: 1,
        variants: [{ variant: 0, attempted: 1, clicked: 0 }, { variant: 1, attempted: 1, clicked: 1 }],
        remainder: { recipients: 2, attempted: 1, accepted: 1, skipped: 1 } } }])
    expect(site.marketing()[2]).toMatchObject({ to: untouched[1], body: { subject: plan.subjects[1] } })
    for (const { body } of site.marketing()) {
      expect(body.from).toEqual({ name: sender.displayName, email: sender.fromEmail })
      expect(body.tracking_settings).toMatchObject({ click_tracking: { enable: false }, open_tracking: { enable: false } })
    }
    await site.control('/agents/api/reviews/' + id + '/reviewed')
    await site.reopen()
    await site.tick()
    expect(await results()).toMatchObject({ review_state: 'reviewed', subject_test: { decision } })
    expect(await site.tool(delegate, args, scope)).toEqual(receipt)
    expect(site.edge.behavior.attempts.slice(attempts).map(row => row.to).sort()).toEqual(readers.filter(email => email !== untouched[0]).sort())
  })
})

test('[EXP-001][CAMP-004] whole-run limit, independent approval, edited variants and delayed policy approval', async () => {
  await newsletter(readers, async site => {
    await enable(site, false)
    const first = await experiment(site)
    const { campaign_id, revision_id } = first
    await site.policy([{ id: 'all', class: '*', do: 'blocked' },
      ...['standard','commitment','live'].map(name => ({ id: name, class: name, do: 'autonomous' })),
      { id: 'sample', class: 'external', max: 2, do: 'autonomous' }])
    expect((await site.review(campaign_id)).authority.disposition).toBe('blocked')
    expect(error(await site.call(delegate, delegated(first), scope))).toBe('policy_blocked')
    await site.policy([automatic])
    await site.api('/api/settings/campaign-approval', 'PUT', { enabled: true })
    expect((await site.tool(delegate, delegated(first), scope)).blockers).toEqual(['campaign.separate-approval'])
    await site.api('/api/settings/campaign-approval', 'PUT', { enabled: false })
    await site.policy([automatic, { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    const stale = await site.call(delegate, delegated(first), scope)
    expect(stale.result.resultType).toBe('input_required')
    await site.optOut(readers[0])
    await site.signup('another@example.test')
    const replaced = await site.review(campaign_id)
    expect(replaced.eligible_recipients).toBe(first.eligible_recipients)
    expect(replaced.review_digest).not.toBe(first.review_digest)
    expect((await site.decide(stale)).body.approval).toMatchObject({ state: 'refused', code: 'approval_evidence_changed' })
    const pending = await site.call(delegate, delegated(replaced), scope)
    expect(pending.result.resultType).toBe('input_required')
    expect((await site.report(campaign_id)).state).toBe('draft')
    expect((await site.review(campaign_id)).authority).toMatchObject({ pending_approvals: 1, matching_digest: 1 })
    await site.api('/api/campaign-revisions/' + revision_id, 'PATCH', { subjectTest: { ...plan, defaultVariant: 1 } })
    expect((await site.decide(pending)).body.approval).toMatchObject({ state: 'refused', code: 'approval_evidence_changed' })
    const current = await site.review(campaign_id)
    expect(current.review_digest).not.toBe(first.review_digest)
    expect(current.review_digest).not.toBe(replaced.review_digest)
    expect(current.authority.requires_approval).toBe(true)
    const args = delegated(current)
    const approved = await site.call(delegate, args, scope)
    site.queues.hold()
    expect((await site.decide(approved)).body.approval.state).toBe('executed')
    expect(await site.tool(delegate, args, scope)).toMatchObject({ scheduled: true, decision: 'approval', subject_test: { defaultVariant: 1 } })
    await site.api('/api/campaigns/' + campaign_id + '/cancel', 'POST', {})
    site.queues.release()
    await site.tick()
    expect(site.marketing()).toHaveLength(0)
  })
})

// Each installation still waits through its own full subject window. Overlap
// two clocks per case and drain both installations even if one step rejects.
for (const changes of [['Stop', 'revocation'], ['withdrawal', 'sender change']]) {
  test('[SEND-001][EXP-001] ' + changes.join(' or ') + ' between autonomous sample and winner fences the remainder', async () => {
    await independentSteps(changes.map(change => [change, () => checkRemainderFence(change)]))
  })
}

function checkRemainderFence(change: string) {
  return newsletter(readers, async site => {
    await enable(site, false)
    const current = await experiment(site)
    const { campaign_id } = current
    const args = delegated(current)
    const receipt = await site.tool(delegate, args, scope)
    expect(receipt).toMatchObject({ decision: 'autonomous', scheduled: true })
    await site.tick()
    const read = () => site.owner(campaign_id)
    await expect.poll(() => site.marketing().length, { timeout: 20000 }).toBe(2)
    const cutoff = (await read()).revision.subjectTestEndsAt
    if (change === 'Stop') await site.stop()
    if (change === 'revocation') await site.revokeConsent()
    if (change === 'withdrawal') await enable(site, false, false)
    if (change === 'sender change') await site.api('/api/settings/sender', 'PUT', {
      ...sender, physicalAddress: '1 Example Lane, Brisbane QLD 4000, Australia',
    })
    await site.reopen()
    if (change === 'Stop' || change === 'revocation') {
      expect(await site.status(delegate, args, scope)).toBe(401)
    } else {
      const available = (await site.tools(scope)).map(tool => tool.name)
      expect(available).toEqual(change === 'withdrawal' ? [] : [delegate])
      expect(await site.tool(delegate, args, scope)).toEqual(receipt)
    }
    await untilCutoff(cutoff)
    await site.tick()
    await expect.poll(async () => (await read()).results.steps[0].pauses, { timeout: 20000 })
      .toContainEqual(expect.objectContaining({ reason: 'agent-authority', resumedAt: null }))
    const db = await site.database('DB')
    expect(await db.prepare('SELECT subject_test_result_json decision FROM step_dispatches WHERE revision_id=?')
      .bind(current.revision_id).first()).toEqual({ decision: null })
    await site.api('/api/campaigns/' + campaign_id + '/cancel', 'POST', {})
    await site.reopen()
    await site.tick()
    expect(site.marketing()).toHaveLength(2)
  })
}

test('[SURFACE-006][EXP-001] test delegation alone holds before dispatch and a separate retrospective choice supports flag and undo', async () => {
  await newsletter(readers, async site => {
    await site.policy([automatic, review])
    const settings = await enable(site, false)
    expect(settings.delegation).toMatchObject({ subjectTests: true, retrospective: false })
    await expect(site.api('/api/settings/campaign-approval', 'PUT', {
      expectedId: 'disabled', delegation: { subjectTests: true, retrospective: true },
    })).rejects.toThrow('HTTP 409')
    const testIssue = await experiment(site)
    expect(testIssue.authority).toMatchObject({ review_mode: 'pre_send', reviewer_available: true })
    site.queues.hold()
    const call = await site.call(delegate, delegated(testIssue), scope)
    expect(call.result.structuredContent.delivery).toBe('awaiting_review')
    const id = call.result._meta['com.runeditrun/review'].id
    expect((await site.report(testIssue.campaign_id)).results).toMatchObject({
      held: 4, queued: 4, review_mode: 'pre_send', review_state: 'open',
    })
    await site.control('/agents/api/reviews/' + id + '/undo')
    await enable(site, true, false)
    const plain = await site.draft()
    expect(plain.authority).toMatchObject({ review_mode: 'retrospective', subject_tests_enabled: false })
    const preview = async grant => (await site.tool('mango.issues.review', { campaign_id: plain.campaign_id },
      'campaigns:read ' + grant)).authority
    expect(await preview(sendScope)).toMatchObject({ tool: schedule, can_request_now: true, review_mode: 'pre_send' })
    expect(await preview(scope)).toMatchObject({ tool: delegate, can_request_now: true, review_mode: 'retrospective' })
    const open = await site.call(delegate, delegated(plain), scope)
    expect(open.result.structuredContent.delivery).toBe('queued')
    const path = '/agents/api/reviews/' + open.result._meta['com.runeditrun/review'].id
    await site.control(path + '/flag')
    expect((await site.report(plain.campaign_id)).results).toMatchObject({ review_state: 'flagged', held: 4 })
    await site.control(path + '/undo')
    site.queues.release()
    await site.tick()
    expect(site.marketing()).toHaveLength(0)
    await site.policy([automatic, review], { reviewers: ['role:editor'] })
    const inaccessible = await site.draft()
    expect(inaccessible).toMatchObject({ ready_to_schedule: false, authority: { reviewer_available: false } })
    expect(error(await site.call(delegate, delegated(inaccessible), scope))).toBe('invalid_arguments')
    expect((await site.report(inaccessible.campaign_id)).state).toBe('draft')
  })
})
