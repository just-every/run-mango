import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { providerEdge } from '../go-live/edge'
import { eventSigner } from '../go-live/sendgrid-events'
import { sender } from '../go-live/harness'
import { agentInstallation } from './agent-installation.mjs'

const schedule = 'mango.issues.schedule'
const sendScope = 'campaigns:send'
const fresh = () => ({ idempotency_key: crypto.randomUUID() })
const error = answer => answer.result?._meta?.['com.runeditrun/error']?.code ?? answer.body?.error?.data?.code

async function newsletter(readers: string[], journey) {
  const edge = await providerEdge()
  let site
  try {
    site = await agentInstallation(edge, eventSigner())
    const { api, tool, request } = site
    const confirm = async (pattern: RegExp) => {
      const text = edge.sends.at(-1)!.body.content.find(part => part.type === 'text/plain').value
      const response = await request(text.match(pattern)[0], { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })
      expect(response.status).toBe(200)
      await response.body.cancel()
    }
    await api('/api/settings/sender', 'PUT', sender)
    await api('/api/settings/sender/confirmation', 'POST', {})
    await confirm(/https:\/\/\S+\/sender-check\/\S+/)
    const signup = async (email: string) => {
      await wait(650)
      const { disclosure } = await api('/subscribe/info')
      const { receipt } = await api('/subscribe/info', 'POST', { embedded: false, medium: 'social' })
      await api('/subscribe', 'POST', { email, consent: true, disclosure, formReceipt: receipt })
      await confirm(/https:\/\/\S+\/consent\/confirm\/\S+/)
    }
    for (const reader of readers) await signup(reader)
    const marketing = () => edge.sends.filter(send => send.body.headers?.['List-Unsubscribe'])
    const review = campaign_id => tool('mango.issues.review', { campaign_id }, 'campaigns:read')
    const report = async campaign_id => (await tool('mango.newsletter.report', { campaign_id }, 'reports:read')).issues[0]
    const draft = async (extra = {}) => {
      // Wait across the seed's 23:59 cutoff when a due-now test would
      // otherwise miss its window while exercising a decision or restart.
      const untilMidnight = 86400000 - (Date.now() + 10 * 3600000) % 86400000
      if (!('send_at' in extra) && untilMidnight < 90000) await wait(untilMidnight + 100)
      return tool('mango.issues.draft', {
        subject: 'Winter harvest', preheader: 'At the market', body_html: '<p>Blood oranges this week.</p>',
        audience_id: 'newsletter', send_at: sendTime(), ...extra, ...fresh(),
      }, 'campaigns:write')
    }
    const optOut = async email => {
      const { contacts } = await api('/api/contacts/search?address=' + encodeURIComponent(email))
      await api('/api/contacts/' + contacts[0].id + '/opt-out', 'POST', { channel: 'email' })
    }
    const send = args => site.call(schedule, args, sendScope)
    const owner = campaign_id => api('/api/campaigns/' + campaign_id)
    const tick = () => site.scheduled({ cron: '* * * * *' })
    await journey({ ...site, signup, draft, review, report, marketing, edge, optOut, send, owner, tick })
    expect(edge.unexpected).toHaveLength(0)
  } finally {
    try { await site?.close() } finally { await edge.close() }
  }
}

// The seed takes a whole minute in Australia/Brisbane (UTC+10). 23:59 is its deadline.
function sendTime(instant = Date.now()) {
  return new Date(instant + 10 * 3600000).toISOString().slice(0, 16)
}
function commit({ campaign_id, revision_id, saved_at, audience, review_digest }) {
  return { campaign_id, revision_id, saved_at, audience_id: audience.id, review_digest, ...fresh() }
}

const automatic = { id: 'all', class: '*', do: 'autonomous' }
const approval = { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }

test('[SURFACE-005][SEND-001] a scoped agent commits the reviewed issue and follows actual email outcomes after restart', async () => {
  const readers = ['one@example.test', 'two@example.test', 'leave@example.test', 'cleaned@example.test', 'fail@example.test']
  await newsletter(readers, async site => {
    const { signup_cohorts } = await site.tool('mango.newsletter.report', {}, 'reports:read')
    const audience_id = signup_cohorts.rows.find(row => row.source === 'Social').audience_id
    await site.signup('outside@example.test')
    let due = Math.ceil((Date.now() + 12000) / 60000) * 60000
    if (sendTime(due).endsWith('23:59')) due += 60000
    const saved = await site.draft({ audience_id, send_at: sendTime(due) })
    const { campaign_id, revision_id } = saved
    const review = await site.review(campaign_id)
    expect(review.ready_to_approve).toBe(true)
    expect(review.ready_to_schedule).toBe(true)
    expect(review.eligible_recipients).toBe(5)
    expect((await site.report(campaign_id)).state).toBe('draft')
    expect(site.marketing()).toHaveLength(0)
    const tools = await site.tools()
    expect(tools.map(tool => tool.name)).toContain(schedule)
    expect(tools.find(tool => tool.name === schedule)._meta).toMatchObject({
      'com.runeditrun/scope': sendScope, 'com.runeditrun/classes': ['commitment', 'external', 'live'],
    })
    expect(review.scheduled_at).toBe(new Date(due).toISOString())
    expect(review.review_digest).toBeTruthy()
    const args = commit(review)
    expect(await site.status(schedule, args, 'campaigns:write')).toBe(403)
    expect(error(await site.send({ ...args, audience_id: 'newsletter' }))).toBe('approval_evidence_changed')
    expect((await site.report(campaign_id)).results).toBeUndefined()
    site.queues.hold()
    const answer = await site.send(args)
    expect(error(answer)).toBeUndefined()
    expect(answer.status).toBe(200)
    expect(answer.decision).toMatchObject({ disposition: 'autonomous', classes: [
      { class: 'commitment', facts: { measure: 0, currency: 'USD' } },
      { class: 'external', facts: { measure: 5, counterparty: 'known' } },
      { class: 'live', facts: { measure: 1, service: 'email:' + campaign_id } },
    ] })
    const receipt = answer.result.structuredContent
    expect(receipt).toMatchObject({ campaign_id, revision_id, audience_id, state: 'scheduled', scheduled: true,
      recipients: 5, scheduled_at: review.scheduled_at, operation_id: answer.decision.id })
    expect((await site.send(args)).result.structuredContent).toEqual(receipt)
    expect(error(await site.send({ ...args, saved_at: 0 }))).toBe('idempotency_conflict')
    expect(error(await site.send({ ...args, ...fresh() }))).toBe('approval_evidence_changed')
    expect(await site.report(campaign_id)).toMatchObject({ state: 'scheduled',
      results: { revision_id, audience_id, queued: 5, accepted: 0, delivered: 0 } })
    const audit = await site.person('/agents/api/audit?class=external')
    expect(audit.differs_from_policy).toBe(0)
    expect(audit.rows.filter(row => row.outcome === 'done')).toMatchObject([
      { operation_id: receipt.operation_id, resource: { kind: 'campaign-revision', id: revision_id }, approval: null },
    ])
    const native = await site.owner(campaign_id)
    expect(native.attribution.revisionApprover).toBeNull()
    expect(native.attribution.scheduledBy.agentName).toBe(native.attribution.preparedBy.agentName)
    await site.optOut(readers[2])
    const preview = await site.api('/api/audience/import-preview', 'POST', {
      files: [{ name: 'cleaned.csv', preset: 'csv-cleaned', csv: 'Email Address,First Name\n' + readers[3] + ',Removed' }],
    })
    let { job } = await site.api('/api/audience/imports', 'POST', { fingerprint: preview.fingerprint })
    while (['queued', 'applying'].includes(job.state)) {
      job = (await site.api('/api/audience/imports/' + job.id + '/resume', 'POST', {})).job
    }
    site.edge.behavior.refuse(readers[4], 400, 1)
    const before = site.edge.behavior.attempts.length
    site.queues.release()
    await site.tick()
    await wait(Math.max(1, due - Date.now() + 300))
    await site.tick()
    const totals = { revision_id, audience_id, recipients: 5, queued: 0, held: 0, skipped: 2,
      accepted: 2, accepted_recipients: 2, delivered: 0, unresolved: 2, failed: 1 }
    await expect.poll(async () => (await site.report(campaign_id)).results, { timeout: 30000 }).toMatchObject(totals)
    await site.reopen()
    await site.tick()
    expect((await site.report(campaign_id)).results).toMatchObject(totals)
    expect((await site.send(args)).result.structuredContent).toEqual(receipt)
    const attempts = site.edge.behavior.attempts.slice(before)
    expect(attempts.every(row => row.at >= due)).toBe(true)
    expect(attempts.map(row => row.to).sort()).toEqual([readers[4], readers[0], readers[1]])
    expect(site.marketing().map(row => row.to).sort()).toEqual(readers.slice(0, 2))
  })
})

test('[SURFACE-005][CAMP-004] policy denial, stale edits, human approval and same-size audience changes', async () => {
  await newsletter(['first@example.test'], async site => {
    const implicit = await site.draft({ audience_id: undefined })
    expect(implicit.audience.selection_recorded).toBe(false)
    expect(implicit.ready_to_schedule).toBe(false)
    expect(error(await site.send(commit(implicit)))).toBe('approval_evidence_changed')
    const initial = await site.draft()
    const { campaign_id } = initial
    await site.policy([automatic, { id: 'no-mail', class: 'external', do: 'blocked' }])
    expect(error(await site.send(commit(initial)))).toBe('policy_blocked')
    await site.policy([automatic, approval])
    await site.api('/api/insights/open-tracking', 'PUT', { enabled: true })
    expect(error(await site.send(commit(initial)))).toBe('approval_evidence_changed')
    const updated = await site.review(campaign_id)
    expect(updated.open_tracking_enabled).toBe(true)
    const edited = await site.draft({ campaign_id, subject: 'Changed after review' })
    expect(error(await site.send(commit(updated)))).toBe('approval_evidence_changed')
    const held = await site.send(commit(edited))
    expect(held.result.resultType).toBe('input_required')
    expect(held.decision.disposition).toBe('approval')
    expect((await site.owner(campaign_id)).campaign.state).toBe('draft')
    expect((await site.decide(held, 'reject')).body.approval.state).toBe('rejected')
    const stale = await site.send(commit(edited))
    await site.optOut('first@example.test')
    await site.signup('second@example.test')
    const current = await site.review(campaign_id)
    expect(current.eligible_recipients).toBe(edited.eligible_recipients)
    expect(current.review_digest).not.toBe(edited.review_digest)
    expect((await site.decide(stale)).body.approval).toMatchObject({ state: 'refused', code: 'approval_evidence_changed' })
    expect((await site.report(campaign_id)).results).toBeUndefined()
    const args = commit(current)
    const pending = await site.send(args)
    expect(pending.result.resultType).toBe('input_required')
    expect(site.marketing()).toHaveLength(0)
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    const approved = await site.send(args)
    expect(approved.result.structuredContent).toMatchObject({ scheduled: true, operation_id: pending.decision.id })
    expect(approved.result._meta['com.runeditrun/receipt'].approved_by).toHaveLength(1)
    await site.tick()
    await expect.poll(async () => (await site.report(campaign_id)).results.accepted, { timeout: 30000 }).toBe(1)
    expect(site.marketing().map(row => row.to)).toEqual(['second@example.test'])
  })
})

test('[SURFACE-006][SEND-001] daily limits cover competing commitments and review holds the queue until marked', async () => {
  await newsletter(['reader@example.test'], async site => {
    const first = await site.draft(), second = await site.draft()
    await site.policy([
      { id: 'otherwise', class: '*', do: 'blocked' },
      ...['standard', 'commitment', 'live'].map(name => ({ id: name, class: name, do: 'autonomous' })),
      { id: 'one', class: 'external', seed: 'mango', max: 1, max_per_day: 1, do: 'review' },
    ])
    site.queues.hold()
    const calls = await Promise.all([first, second].map(draft => site.send(commit(draft))))
    const winner = calls.findIndex(answer => answer.result?.structuredContent?.scheduled)
    expect(winner).toBeGreaterThanOrEqual(0)
    expect(error(calls[1 - winner])).toBe('policy_blocked')
    const { campaign_id } = [first, second][winner]
    const review = calls[winner].result._meta['com.runeditrun/review']
    expect(review.id).toBeTruthy()
    expect(calls[winner].result.structuredContent.delivery).toBe('awaiting_review')
    expect((await site.report(campaign_id)).results).toMatchObject({ held: 1, queued: 1, accepted: 0, authority_hold: expect.any(String) })
    site.queues.release()
    await site.tick()
    await expect.poll(async () => (await site.owner(campaign_id)).results.steps[0].pauses, { timeout: 20000 })
      .toContainEqual(expect.objectContaining({ reason: 'agent-authority', resumedAt: null }))
    expect(site.marketing()).toHaveLength(0)
    await site.control('/agents/api/reviews/' + review.id + '/reviewed')
    await site.tick()
    await expect.poll(async () => (await site.report(campaign_id)).results.accepted, { timeout: 20000 }).toBe(1)
    const undo = await site.control('/agents/api/reviews/' + review.id + '/undo', {}, 409)
    expect(undo.code).toBe('undo_unavailable')
    expect((await site.report(campaign_id)).results).toMatchObject({ accepted: 1, skipped: 0 })
    expect(site.marketing()).toHaveLength(1)
  })
})

test('[CAMP-004][SEND-001] separate approval, Pause and provider caps cannot be bypassed and changed sender stops the winner of a race', async () => {
  await newsletter(['waiting@example.test'], async site => {
    const draft = await site.draft()
    const { campaign_id } = draft
    await site.api('/api/settings/campaign-approval', 'PUT', { enabled: true })
    expect((await site.review(campaign_id)).ready_to_approve).toBe(false)
    expect((await site.send(commit(draft))).result.structuredContent).toMatchObject({
      scheduled: false, state: 'held', blockers: ['campaign.separate-approval'],
    })
    await site.api('/api/settings/campaign-approval', 'PUT', { enabled: false })
    await site.control('/agents/api/pause', { paused: true })
    expect(error(await site.send(commit(draft)))).toBe('agents_paused')
    await site.control('/agents/api/pause', { paused: false })
    await site.policy([automatic], { spend: { caps: [{ seed: 'mango', specialist: 'marketing', microusd_per_day: 1 }] } })
    expect(error(await site.send(commit(draft)))).toBe('spend_caps_not_enforced')
    expect((await site.report(campaign_id)).state).toBe('draft')
    await site.policy([automatic])
    site.queues.hold()
    const race = await Promise.all([site.send(commit(draft)), site.send(commit(draft))])
    expect(race.filter(answer => answer.result.structuredContent?.scheduled)).toHaveLength(1)
    expect(race.map(error)).toContain('approval_evidence_changed')
    await site.api('/api/settings/sender', 'PUT', { ...sender, physicalAddress: '1 Example Lane, Brisbane QLD 4000, Australia' })
    site.queues.release()
    await site.tick()
    await expect.poll(async () => (await site.report(campaign_id)).results, { timeout: 20000 })
      .toMatchObject({ queued: 1, held: 1, accepted: 0 })
    expect(site.marketing()).toHaveLength(0)
    await site.api('/api/campaigns/' + campaign_id + '/cancel', 'POST', {})
  })
})

test('[SURFACE-006][SEND-001] review Undo cancels just the queued revision and replay cannot revive it', async () => {
  await newsletter(['undo@example.test'], async site => {
    const draft = await site.draft()
    await site.policy([automatic, { id: 'watch', class: 'live', do: 'review' }])
    site.queues.hold()
    const args = commit(draft)
    const held = await site.send(args)
    const review = held.result._meta['com.runeditrun/review']
    const undo = await site.control('/agents/api/reviews/' + review.id + '/undo')
    expect(undo.review.state).toBe('undone')
    site.queues.release()
    await site.reopen()
    await site.tick()
    expect((await site.send(args)).result.structuredContent).toEqual(held.result.structuredContent)
    expect(await site.report(draft.campaign_id)).toMatchObject({ state: 'cancelled',
      results: { revision_id: draft.revision_id, skipped: 1, queued: 0, accepted: 0 } })
    expect(site.marketing()).toHaveLength(0)
  })
})

test('[SEND-001][SURFACE-002] a policy change during handoff preserves the first receipt and prevents the next send', async () => {
  await newsletter(['early@example.test', 'later@example.test'], async site => {
    const draft = await site.draft()
    const { campaign_id } = draft
    site.queues.hold()
    expect((await site.send(commit(draft))).result.structuredContent.recipients).toBe(2)
    await site.api('/api/campaigns/' + campaign_id + '/pause', 'POST', {})
    expect(await site.report(campaign_id)).toMatchObject({ state: 'paused', results: { queued: 2, held: 2 } })
    await site.api('/api/campaigns/' + campaign_id + '/resume', 'POST', {})
    site.edge.behavior.delayMarketingResponses(2500)
    site.queues.release()
    await expect.poll(() => site.marketing().length, { intervals: [50, 100], timeout: 20000 }).toBe(1)
    await site.policy([automatic, { id: 'stop-mail', class: 'external', do: 'blocked' }])
    await expect.poll(async () => (await site.report(campaign_id)).results, { timeout: 20000 })
      .toMatchObject({ queued: 1, held: 1, accepted: 1, delivered: 0 })
    await site.tick()
    await expect.poll(async () => (await site.owner(campaign_id)).results.steps[0].pauses, { timeout: 20000 })
      .toContainEqual(expect.objectContaining({ reason: 'agent-authority', resumedAt: null }))
    await site.api('/api/campaigns/' + campaign_id + '/cancel', 'POST', {})
    await site.reopen()
    await site.tick()
    expect((await site.report(campaign_id)).results).toMatchObject({ accepted: 1, skipped: 1, queued: 0 })
    expect(site.marketing()).toHaveLength(1)
  })
})

for (const stop of ['Business Stop', 'consent revoked', 'agent revoked']) {
  test('[SEND-001][SURFACE-006] ' + stop + ' after scheduling holds due work and the owner can cancel it', async () => {
    await newsletter(['held@example.test'], async site => {
      const draft = await site.draft()
      const { campaign_id } = draft
      site.queues.hold()
      const args = commit(draft)
      expect((await site.send(args)).result.structuredContent.scheduled).toBe(true)
      if (stop === 'Business Stop') await site.stop()
      else if (stop === 'agent revoked') {
        const { agents } = await site.person('/agents/api/agents')
        await site.control('/agents/api/agents/' + agents[0].id + '/revoke')
      } else await site.revokeConsent()
      expect(await site.status(schedule, args, sendScope)).toBe(401)
      site.queues.release()
      await site.tick()
      await expect.poll(async () => (await site.owner(campaign_id)).results.steps[0].pauses, { timeout: 20000 })
        .toContainEqual(expect.objectContaining({ reason: 'agent-authority', resumedAt: null }))
      await site.api('/api/campaigns/' + campaign_id + '/cancel', 'POST', {})
      await site.reopen()
      await site.tick()
      expect((await site.owner(campaign_id)).results.steps[0].counts).toEqual([
        { disposition: 'skipped', reason: 'campaign-cancelled', count: 1 },
      ])
      expect(site.marketing()).toHaveLength(0)
    })
  })
}
