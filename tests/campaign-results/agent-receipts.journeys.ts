import { test, expect } from '@playwright/test'
import { error, fresh, newsletter, sendTime } from './agent-newsletter'
import { delegate, delegated, enable, plan, scope } from './delegation'
import { waitingAnswer } from '../support/waiting-answer.mjs'

const automatic = { id: 'ordinary', class: '*', do: 'autonomous' }
const ask = { id: 'ask', class: 'external', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }
const receipt = 'com.runeditrun/receipt'

function withheld(answer, code?: string) {
  if (code) expect(error(answer)).toBe(code)
  else expect(answer.result.resultType).toBe('input_required')
  expect(answer.result.structuredContent).toBeUndefined()
  expect(answer.result._meta[receipt]).toBeUndefined()
  expect(answer.decision.classes.map(item => item.facts)).toEqual([{}, {}, {}])
  // Only a waiting answer names the facts the policy decided on, for the owner's Today. The review showed the agent the same count.
  const { facts, rest } = waitingAnswer(answer)
  expect(facts?.map(item => item.facts)).toEqual(code ? undefined : [
    { measure: 0, currency: 'USD', counterparty: 'known' }, { measure: 4, counterparty: 'known' },
    { measure: 1, service: expect.stringMatching(/^email:/) },
  ])
  expect(JSON.stringify(rest)).not.toMatch(/eligible readers|Saturday market|Orange harvest|subject_test|recipients|measure|counterparty|email:/)
}

test('[SURFACE-005][EXP-001] only an authorized successful retry releases the approved audience and receipt', async () => {
  await newsletter(['one', 'two', 'three', 'four'].map(name => name + '@example.test'), async site => {
    await enable(site, false)
    const draft = await site.draft({ subject_test: plan, tracking_enabled: true,
      body_html: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>',
      send_at: sendTime(Date.now() + 86400000).slice(0, 10) + 'T12:00' })
    await site.policy([automatic, ask])
    const args = delegated(await site.review(draft.campaign_id))
    const call = request => site.call(delegate, request, scope)
    const rejected = { ...args, ...fresh() }
    const first = await call(rejected)
    withheld(first)
    expect((await site.decide(first, 'reject')).body.approval.state).toBe('rejected')
    withheld(await call(rejected), 'approval_rejected')
    const pending = await call(args)
    withheld(pending)
    const id = pending.result._meta['com.runeditrun/approval'].id
    const { approval } = await site.person('/agents/api/approvals/' + id)
    expect(approval.summary.items).toContain('4 eligible readers in newsletter')
    expect(approval.classes.find(item => item.class === 'external').facts.measure).toBe(4)
    await site.reopen()
    const retained = await call(args)
    withheld(retained)
    expect(retained.result._meta['com.runeditrun/approval'].id).toBe(id)
    expect((await site.owner(draft.campaign_id)).campaign.state).toBe('draft')
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    const success = await call(args)
    expect(success.result.structuredContent).toMatchObject({ scheduled: true, recipients: 4, subject_test: { sample: 2, remainder: 2 } })
    const original = success.result._meta[receipt]
    expect(original).toMatchObject({ approval_id: id, decision_id: pending.decision.id,
      decision: { ...pending.decision, classes: success.decision.classes } })
    expect(original.decision.classes.map(({ class: cls, facts }) => ({ class: cls, facts }))).toEqual(approval.classes)
    expect(original.approved_by).toHaveLength(1)
    expect(success.decision.id).not.toBe(pending.decision.id)
    expect((await call(args)).result._meta[receipt]).toEqual(original)
    await site.policy([automatic, { id: 'deny', class: 'external', do: 'blocked' }])
    withheld(await call(args), 'policy_blocked')
    const audit = await site.person('/agents/api/audit')
    const records = audit.rows.filter(row => row.tool === delegate)
    expect(records.filter(row => row.outcome === 'done')).toHaveLength(1)
    expect(records.find(row => row.id === pending.decision.id).classes).toEqual(approval.classes)
    expect(records.at(-1).classes).toEqual(approval.classes)
    expect(audit.differs_from_policy).toBe(0)
    expect((await site.report(draft.campaign_id)).results).toMatchObject({ queued: 4, accepted: 0 })
    expect(site.marketing()).toHaveLength(0)
  })
})
