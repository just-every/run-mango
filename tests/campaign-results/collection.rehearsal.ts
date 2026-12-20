import { test, expect } from '@playwright/test'
import { commit, error, sendTime } from './agent-newsletter'
import { delegate, delegated, enable, experiment, scope } from './delegation'
import { withWorkerBuilds } from './worker-builds'

const refusal = (answer, code) => {
  expect(error(answer)).toBe(code)
  expect(answer.result.structuredContent).toBeUndefined()
  expect(answer.result._meta['com.runeditrun/receipt']).toBeUndefined()
  return JSON.parse(answer.result.content[0].text)
}

test('[SURFACE-006][CAMP-007] lost reply at the daily limit across .28, upgrade, return and upgrade', async () => {
  const parent = process.env.MANGO_PREVIOUS_DIST
  if (!parent) throw new Error('Set MANGO_PREVIOUS_DIST to the unmodified v0.5.28 dist')
  await withWorkerBuilds(parent, async (site, upgrade, rollback) => {
    const send_at = sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00'
    const original = commit(await site.draft({ send_at }))
    const other = commit(await site.draft({ send_at }))
    const { campaign_id, revision_id } = original
    const history = async (id = campaign_id) => (await site.tool('mango.newsletter.report',
      { campaign_id: id, history_only: true }, 'reports:read')).revision_history.rows
    await site.policy([{ id: 'default', class: '*', do: 'blocked' },
      ...['standard', 'commitment', 'live'].map(name => ({ id: name, class: name, do: 'autonomous' })),
      { id: 'four', class: 'external', seed: 'mango', max: 4, max_per_day: 4, do: 'autonomous' }])
    await site.send(original) // lose the reply
    const active = { revision_id, active: true, recipients: 4, queued: 4, accepted: 0, delivered: 0 }
    expect(await history()).toMatchObject([active])
    expect((await site.owner(campaign_id)).campaign.state).toBe('scheduled')
    // Exercise denied collection only. Establish the effect independently.
    const blocked = async args => refusal(await site.send(args), 'policy_blocked')
    expect((await blocked(original)).message).toContain('Nothing ran')
    const retained = async () => {
      const db = await site.database('DB')
      const rows = async sql => (await db.prepare(sql).all()).results
      return JSON.stringify([
        await rows('SELECT * FROM agent_door_calls ORDER BY agent,key'),
        await rows("SELECT * FROM agent_door_usage WHERE classes LIKE '%external%' ORDER BY decision_id"),
        await rows('SELECT id,idempotency_key FROM recipient_steps ORDER BY id'),
      ])
    }
    const before = await retained()
    const [, usage, steps] = JSON.parse(before)
    expect(usage.length).toBe(1)
    const audit = await site.person('/agents/api/audit?class=external')
    expect(audit.rows.filter(row => row.outcome === 'done')).toMatchObject([
      { operation_id: usage[0].decision_id, resource: { kind: 'campaign-revision', id: revision_id } },
    ])
    expect(steps.length).toBe(4)
    await upgrade()
    const denied = await blocked(original)
    expect(denied.message).toContain('This attempt was refused')
    expect(denied.next).toContain('Do not repeat')
    expect(await blocked(other)).toEqual(denied)
    expect((await (await site.read('/agents')).text()).includes('blocked this call')).toBe(true)
    expect(await history(other.campaign_id)).toEqual([])
    expect((await site.owner(other.campaign_id)).campaign.state).toBe('draft')
    expect(await history()).toMatchObject([active])
    expect(await retained() === before).toBe(true)
    const path = '/api/campaigns/' + campaign_id
    const replacement = await site.api(path + '/edit-schedule', 'POST', {})
    await site.api(path + '/approve', 'POST', { revisionId: replacement.revisionId, idempotencyKey: crypto.randomUUID() })
    await site.api(path + '/cancel', 'POST', {})
    const stopped = [{ revision_id: replacement.revisionId, active: true, cancellation_skips: 4 },
      { revision_id, active: false, replacement_skips: 4, accepted: 0, delivered: 0 }]
    expect(await history()).toMatchObject(stopped)
    const after = await retained()
    await rollback()
    expect(await history()).toMatchObject(stopped)
    expect((await blocked(original)).message).toContain('Nothing ran')
    await upgrade()
    expect(await blocked(original)).toEqual(denied)
    expect(await history()).toMatchObject(stopped)
    expect(await retained() === after).toBe(true)
    expect(site.marketing()).toHaveLength(0)
  })
})

test('[SURFACE-005][EXP-001] an approved .28 subject test survives refused collection and Pause', async () => {
  const parent = process.env.MANGO_PREVIOUS_DIST
  if (!parent) throw new Error('Set MANGO_PREVIOUS_DIST to the unmodified v0.5.28 dist')
  await withWorkerBuilds(parent, async (site, upgrade, rollback) => {
    await enable(site, false)
    const automatic = { id: 'all', class: '*', do: 'autonomous' }
    const sign = { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }
    await site.policy([automatic, sign])
    const args = delegated(await experiment(site, 5))
    const { campaign_id, revision_id } = args
    const call = () => site.call(delegate, args, scope)
    const pending = await call()
    expect(pending.result.resultType).toBe('input_required')
    const id = pending.result._meta['com.runeditrun/approval'].id
    const queue = async () => (await site.person('/agents/api/approvals')).approvals
    const [saved] = await queue()
    expect(saved).toMatchObject({ id, state: 'pending', tool: delegate, decision_id: pending.decision.id })
    expect(saved.classes.find(item => item.class === 'external').facts.measure).toBe(4)
    await upgrade()
    // A known pending duplicate tests Activity without opening a second request.
    expect((await call()).result.resultType).toBe('input_required')
    const activity = await (await site.read('/agents')).text()
    expect(activity.includes('Repeated request')).toBe(true)
    expect(activity.includes('Result sent to the agent')).toBe(false)
    expect(await queue()).toEqual([saved])
    expect((await site.review(campaign_id)).authority.matching_digest).toBe(1)
    expect((await site.owner(campaign_id)).campaign.state).toBe('draft')
    site.queues.hold()
    await site.decide(pending) // approval response lost
    const [approved] = await queue()
    expect(approved).toMatchObject({ ...saved, state: 'executed', approvals: [expect.any(Object)] })
    const page = await (await site.read('/agents/approvals/' + id)).text()
    expect(/Approved.*tool.*result/i.test(page)).toBe(true)
    expect(page.includes('Approved and done')).toBe(false)
    const history = async () => (await site.tool('mango.newsletter.report',
      { campaign_id, history_only: true }, 'reports:read')).revision_history.rows
    const scheduled = { revision_id, recipients: 4, active: true, accepted: 0, delivered: 0,
      subject_test: { sample: { recipients: 2 }, remainder: { recipients: 2 } } }
    expect(await history()).toMatchObject([scheduled])
    await site.policy([automatic, { ...sign, wait: 'PT2H' }])
    expect(refusal(await call(), 'approval_required').next).toContain('Do not repeat')
    await site.policy([automatic, { id: 'watch', class: 'external', do: 'review' }])
    expect(refusal(await call(), 'review_required').next).toContain('Do not repeat')
    expect((await site.person('/agents/api/reviews')).reviews).toEqual([])
    await site.policy([{ id: 'default', class: '*', do: 'blocked' },
      ...['standard', 'commitment', 'live'].map(name => ({ id: name, class: name, do: 'autonomous' })),
      { id: 'sample', class: 'external', max: 2, do: 'review' }])
    const limited = await call()
    refusal(limited, 'policy_blocked')
    expect(limited.decision.classes.find(item => item.class === 'external').facts.measure).toBe(4)
    expect(await history()).toMatchObject([scheduled])
    await site.control('/agents/api/pause', { paused: true })
    expect(refusal(await call(), 'agents_paused').next).toContain('Stop calling tools')
    expect(error(await site.call('mango.newsletter.report', { campaign_id, history_only: true }, 'reports:read'))).toBe('agents_paused')
    expect((await site.owner(campaign_id)).campaign.state).toBe('scheduled')
    await site.api('/api/campaigns/' + campaign_id + '/cancel', 'POST', {})
    await rollback()
    expect(await queue()).toEqual([approved])
    await upgrade()
    expect(await queue()).toEqual([approved])
    expect((await site.owner(campaign_id)).campaign.state).toBe('cancelled')
    expect(site.marketing()).toHaveLength(0)
  })
})
