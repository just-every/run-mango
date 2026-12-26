import { test, expect } from '@playwright/test'
import { resendBindings } from '../go-live/resend-bindings'
import { openPage } from '../support/navigation'
import { ownerBrowser } from './welcome'
import { commit, error, fresh, newsletter, schedule, sendTime, independentSteps } from './agent-newsletter'

test('[SURFACE-005][AUD-007][SEND-006] follow the same proposal through policy, eligibility, acceptance and erasure', async () => {
  const readers = ['outside', 'left', 'optout', 'accepted', 'refused'].map(name => name + '@example.test')
  await newsletter(readers, async site => {
    const { api, review, send, report, evidence } = site
    await api('/api/settings/properties', 'POST', { key: 'market', label: 'Market', type: 'text', options: [] })
    const ids = []
    const member = (i: number, value: boolean) => api('/api/contacts/' + ids[i] + '/properties', 'PUT',
      { fields: { market: value ? 'yes' : 'no' } })
    for (const [i, email] of readers.entries()) {
      const { contacts } = await api('/api/contacts/search?address=' + encodeURIComponent(email))
      ids.push(contacts[0].id)
      await member(i, i !== 4)
    }
    const { segment } = await api('/api/audience/segments', 'POST', {
      name: 'Market readers', exclusionRulesJson: '[]',
      inclusionRuleJson: JSON.stringify({ version: 1, operator: 'all', predicates: [
        { sourceType: 'contact', field: 'property', property: 'market', comparator: 'eq', value: 'yes' },
      ] }),
    })
    const { preview } = await site.tool('mango.audiences.list', { audience_id: segment.id }, 'campaigns:read')
    expect(preview.eligible_count).toBe(4)
    const original = await site.draft()
    const { campaign_id, revision_id } = original
    const initial = await review(campaign_id)
    expect(initial.draft_receipts).toEqual([{ id: original.receipt_id, saved_at: original.saved_at, status: 'unchanged' }])
    const edit = { campaign_id, subject: initial.subject, body_html: '<p>Peaches at the market today.</p>',
      audience_id: segment.id, ...fresh() }
    const save = () => site.tool('mango.issues.draft', edit, 'campaigns:write')
    const edited = await save()
    expect(edited.revision_id).toBe(revision_id)
    expect(edited.receipt_id).not.toBe(original.receipt_id)
    expect(error(await send(commit(initial)))).toBe('approval_evidence_changed')
    const checked = await review(campaign_id)
    const receipts = [
      { id: edited.receipt_id, saved_at: edited.saved_at, status: 'unchanged' },
      { id: original.receipt_id, saved_at: original.saved_at, status: 'superseded' },
    ]
    expect(checked).toMatchObject({ draft_receipts: receipts, eligible_recipients: 4, ready_to_schedule: true })
    expect((await api('/api/campaigns/' + campaign_id + '/review')).draftReceipts).toEqual(receipts)
    expect(await site.status(schedule, commit(checked), 'campaigns:read campaigns:write')).toBe(403)
    const automatic = { id: 'all', class: '*', do: 'autonomous' }
    await site.policy([automatic, { id: 'deny', class: 'external', do: 'blocked' }])
    expect(error(await send(commit(checked)))).toBe('policy_blocked')
    await site.policy([automatic])
    await member(0, false)
    await member(4, true)
    expect(error(await send(commit(checked)))).toBe('approval_evidence_changed')
    expect((await report(campaign_id)).results).toBeUndefined()
    expect(site.marketing()).toHaveLength(0)

    // The proposal is unchanged, while the reviewed population is different.
    expect(await save()).toEqual(edited)
    const current = await review(campaign_id)
    expect(current).toMatchObject({ campaign_id, revision_id, draft_receipts: receipts, saved_at: edited.saved_at,
      eligible_recipients: 4, audience: { id: segment.id } })
    expect(current.review_digest).not.toBe(checked.review_digest)
    site.queues.hold()
    const args = commit(current)
    const result = await send(args)
    const receipt = result.result.structuredContent
    expect(result.decision.disposition).toBe('autonomous')
    expect(receipt).toMatchObject({ campaign_id, revision_id, audience_id: segment.id, scheduled: true, recipients: 4 })
    expect((await send(args)).result.structuredContent).toEqual(receipt)
    expect(await evidence(current)).toMatchObject({ atApproval: 4, steps: [
      { pending: 4, unknown: 4, atDispatch: null, recordedAcceptances: 0 },
    ] })
    await member(0, true) // A new match cannot join the frozen audience.
    await member(1, false)
    await site.optOut(readers[2])
    site.edge.behavior.refuse(readers[4], 400, 1)
    const attempts = site.edge.behavior.attempts.length
    site.queues.release()
    await site.tick()
    const totals = { revision_id, audience_id: segment.id, recipients: 4, skipped: 2, failed: 1,
      accepted: 1, accepted_recipients: 1, delivered: 0, queued: 0, handoff_unknown: 0 }
    await expect.poll(async () => (await report(campaign_id)).results, { timeout: 30000 }).toMatchObject(totals)
    // Counts say why. What concerns a reader shares one reason, and no address appears.
    const why = await report(campaign_id)
    expect(why.results).toMatchObject({ failure_reasons: [{ code: 'provider_refused', count: 1 }], skip_reasons: [{ code: 'reader_left_out', count: 2 }] })
    expect(why.still_open).toMatchObject({ outcome_gaps: 0, outcomes_complete: true, copies_waiting: 0, copies_unknown: 0, rest_finished: true, look_again_at: null })
    expect(JSON.stringify(why)).not.toContain('@example.test')
    const counts = await evidence(current)
    expect(counts).toMatchObject({ campaignId: campaign_id, revisionId: revision_id, atApproval: 4,
      steps: [{ complete: true, atDispatch: 2, observed: { eligible: 2, membership: 1, permission: 1, other: 0 },
        recordedAcceptances: 1, unknown: 0, pending: 0 }] })
    expect(JSON.stringify(await report(campaign_id))).not.toMatch(/atDispatch|dispatch_eligibility|recordedAcceptances|membership|permission/)
    const comparison = async () => (await site.tool('mango.issues.eligibility', { campaign_id, revision_id }, 'reports:eligibility')).evidence
    expect(await comparison()).toEqual(counts)
    const frozen = async () => (await site.tool('mango.issues.compare',
      { revisions: [{ campaign_id, revision_id }] }, 'reports:comparison')).revisions[0].total
    const observed = { frozen: 4, checked: 4, eligible_at_first_check: 2, membership: 1, permission: 1,
      skipped: 2, attempted: 2, attempts: 2, accepted_recipients: 1, refusals: 1 }
    await expect.poll(frozen).toMatchObject(observed)
    const [accepted] = site.marketing()
    expect(accepted.body.content.some(part => part.value.includes('Peaches at the market today.'))).toBe(true)
    let { receipt: erasure } = await api('/api/contacts/' + ids[3], 'DELETE')
    while (erasure.state === 'pending') erasure = (await api('/api/audience/erasures/' + erasure.reference + '/resume', 'POST')).receipt
    expect(erasure.state).toBe('complete')
    await site.reopen()
    await site.tick()
    expect(await evidence(current)).toEqual(counts)
    expect(await comparison()).toEqual(counts)
    expect(await frozen()).toMatchObject({ ...observed, outcome_gaps: 1 })
    expect(await report(campaign_id)).toMatchObject({ results: totals, still_open: { outcome_gaps: 1, outcomes_complete: false } })
    expect((await send(args)).result.structuredContent).toEqual(receipt)
    expect(site.edge.behavior.attempts.slice(attempts).map(row => row.to).sort()).toEqual(readers.slice(3))
    expect(site.marketing().map(row => row.to)).toEqual([readers[3]])
  })
})

test('[SEND-001][SURFACE-006] Business Stop and revocations in flight preserve one acceptance and fence later attempts', async () => {
  const changes = ['Business Stop', 'agent revocation', 'consent revocation']
  await independentSteps(changes.map(change => [
    change, () => newsletter(['first@example.test', 'second@example.test'], async site => {
      const draft = await site.draft()
      const { campaign_id } = draft
      const args = commit(await site.review(campaign_id))
      site.queues.hold()
      expect((await site.send(args)).result.structuredContent.recipients).toBe(2)
      // Signup and marketing share the same sender budget. A recipient can
      // pass the guarded check, then be deferred locally before any HTTP
      // request. Exercise that shared budget with the audience frozen.
      if (change === 'consent revocation') await site.signup('outside@example.test')
      const db = await site.database('DB')
      await expect.poll(async () => (await db.prepare(
        'SELECT count(*) busy FROM provider_pacing WHERE next_at>?'
      ).bind(Date.now()).first()).busy).toBe(0)
      expect((await site.evidence(draft)).steps[0]).toMatchObject({ checked: 0, pending: 2 })
      const before = site.edge.behavior.attempts.length
      const agent = change === 'agent revocation' ? (await site.person('/agents/api/agents')).agents[0].id : null
      // A held HTTP response still has a 15s transport deadline. Start the
      // authority change on arrival, before any polling or status reads.
      const release = site.edge.behavior.holdMarketingResponse()
      try {
        const arrived = site.edge.behavior.nextMarketingRequest()
        site.queues.release()
        await arrived
        expect(site.marketing()).toHaveLength(1)
        if (change === 'Business Stop') await site.stop()
        else if (change === 'agent revocation') await site.control('/agents/api/agents/' + agent + '/revoke')
        else await site.revokeConsent()
        expect(site.edge.behavior.attempts.length - before).toBe(1)
        expect(await site.status(schedule, args, 'campaigns:send')).toBe(401)
        expect(await site.status('mango.newsletter.report', { campaign_id, history_only: true }, 'reports:read')).toBe(401)
        expect((await site.evidence(draft)).steps[0]).toMatchObject({ checked: 1, recordedAcceptances: 0, pending: 2 })
      } finally {
        release()
      }
      await expect.poll(async () => (await site.owner(campaign_id)).results.steps[0].pauses, { timeout: 20000 })
        .toContainEqual(expect.objectContaining({ reason: 'agent-authority', resumedAt: null }))
      const partial = await site.evidence(draft)
      expect(partial).toMatchObject({ atApproval: 2, steps: [{ checked: 1, pending: 1, atDispatch: null,
        recordedAcceptances: 1, observed: { eligible: 1 }, unknown: 1 }] })
      await site.reopen()
      await site.tick()
      expect(await site.evidence(draft)).toEqual(partial)
      await site.api('/api/campaigns/' + campaign_id + '/cancel', 'POST', {})
      await site.tick()
      expect((await site.evidence(draft)).steps[0]).toMatchObject({ pending: 0, recordedAcceptances: 1,
        unknown: 1, atDispatch: null })
      expect(site.edge.behavior.attempts.length - before).toBe(1)
    }),
  ]))
})

test('[CAMP-005][OPER-005] pausing agents holds their schedule without changing native approval or attribution', async () => {
  await newsletter(['reader@example.test'], async site => {
    const agent = await site.draft()
    const human = await site.draft({ subject: 'Owner approved' })
    site.queues.hold()
    expect((await site.send(commit(agent))).result.structuredContent.scheduled).toBe(true)
    await site.control('/agents/api/pause', { paused: true })
    const paused = await site.call('mango.newsletter.report', { campaign_id: agent.campaign_id, history_only: true }, 'reports:read')
    expect(error(paused)).toBe('agents_paused')
    const approve = () => site.api('/api/campaigns/' + human.campaign_id + '/approve', 'POST', {
      revisionId: human.revision_id, savedAt: human.saved_at, idempotencyKey: crypto.randomUUID(),
    })
    const native = await approve()
    expect(native).toMatchObject({ status: 'scheduled', idempotent: false })
    expect(await approve()).toMatchObject({ status: 'scheduled', idempotent: true, revisionDigest: native.revisionDigest })
    const byOwner = (await site.owner(human.campaign_id)).attribution
    expect(byOwner.revisionApprover.operatorId).toBe(byOwner.campaignAuthor.operatorId)
    expect(byOwner.scheduledBy).toBeUndefined()
    const byAgent = (await site.owner(agent.campaign_id)).attribution
    expect(byAgent.revisionApprover).toBeNull()
    expect(byAgent.scheduledBy.agentName).toBe(byAgent.preparedBy.agentName)
    site.queues.release()
    await site.tick()
    await expect.poll(async () => (await site.evidence(human)).steps[0], { timeout: 30000 })
      .toMatchObject({ atDispatch: 1, recordedAcceptances: 1 })
    expect((await site.evidence(agent)).steps[0]).toMatchObject({ checked: 0, pending: 1, recordedAcceptances: 0 })
    await site.api('/api/campaigns/' + agent.campaign_id + '/cancel', 'POST', {})
    await site.reopen()
    await site.tick()
    expect(site.marketing().map(send => send.body.subject)).toEqual(['Owner approved'])
  })
})

test('[SEND-008][RESULT-001] an uncertain handoff survives cancellation and restart until signed provider facts arrive', async ({ page }) => {
  const oneUnknown = { outcome_gaps: 0, outcomes_complete: true, copies_waiting: 0, copies_leaving: 0, copies_unknown: 1, rest_finished: true, waiting_on: [] }
  const successorReport = async (site, campaign_id) => {
    const successor = await site.delegate('reports:read', { separateAgent: true })
    const read = async args => (await successor('mango.newsletter.report', args)).result.structuredContent.issues
    return async () => {
      const [issue] = await read({ campaign_id })
      expect(issue.still_open.says).toBeTruthy()
      expect((await read({})).find(row => row.campaign_id === campaign_id).still_open).toEqual(issue.still_open)
      return issue
    }
  }

  await newsletter(['lost@example.test'], async site => {
    const draft = await site.draft()
    const args = commit(draft)
    site.edge.loseResponseFor('lost@example.test')
    const before = site.edge.behavior.attempts.length
    const receipt = (await site.send(args)).result.structuredContent
    await site.tick()
    await expect.poll(async () => (await site.report(draft.campaign_id)).still_open, { timeout: 30000 }).toMatchObject(oneUnknown)
    await site.api('/api/campaigns/' + draft.campaign_id + '/cancel', 'POST', {})
    await site.reopen()
    await site.tick()
    expect((await site.send(args)).result.structuredContent).toEqual(receipt)
    expect((await site.evidence(draft)).steps[0]).toMatchObject({ pending: 1, atDispatch: 1, recordedAcceptances: 0 })
    const report = await successorReport(site, draft.campaign_id)
    const issue = await report()
    expect(issue.results).toMatchObject({
      handoff_unknown: 1, outcome_unconfirmed: 0, skipped: 0, failed: 0, accepted: 0, delivered: 0,
      uncertain_readers_url: expect.stringMatching(new RegExp('/app/campaigns/' + draft.campaign_id + '$')),
    })
    expect(issue.still_open).toMatchObject({ ...oneUnknown, unknown_can_change: 'only_on_provider_report', unknown_settles_by: null, look_again_at: null })
    expect(site.edge.behavior.attempts.length - before).toBe(1)
    const revisions = [{ campaign_id: draft.campaign_id, revision_id: draft.revision_id }]
    const comparison = await site.tool('mango.issues.compare', { revisions }, 'reports:comparison')
    expect(comparison.revisions[0].total).toMatchObject({ attempts: 1, recorded_outcomes: 1, unknown_outcomes: 1,
      refusals: 0, accepted_recipients: 0, delivered: 0 })
    const [attempt] = site.marketing()
    await site.notify(attempt, ['processed'])
    const known = await report()
    expect(known.results).toMatchObject({ handoff_unknown: 0, accepted: 1, delivered: 0 })
    expect(known.results).not.toHaveProperty('uncertain_readers_url')
    expect(known.still_open.says).not.toBe(issue.still_open.says)
    expect(known.still_open).toMatchObject({ ...oneUnknown, copies_unknown: 0, unknown_can_change: null, unknown_settles_by: null, look_again_at: null })
    await site.notify(attempt, ['processed', 'delivered'])
    await site.notify(attempt, ['delivered'])
    await site.tick()
    expect((await site.evidence(draft)).steps[0]).toMatchObject({ pending: 0, atDispatch: 1, recordedAcceptances: 1 })
    expect(await report()).toMatchObject({ state: 'cancelled', results: {
      handoff_unknown: 0, skipped: 0, failed: 0, accepted: 1, delivered: 1,
    } })
    expect(site.edge.behavior.attempts.length - before).toBe(1)
  })

  const minute = 60000
  const lookupReader = 'lookup@example.test'
  const lostLookup = async site => {
    const draft = await site.draft()
    const { resend } = site.edge
    resend.loseResponseFor(lookupReader)
    const before = resend.attempts.length
    expect((await site.send(commit(draft))).result.structuredContent.scheduled).toBe(true)
    await site.tick()
    const open = async () => (await site.report(draft.campaign_id)).still_open
    await expect.poll(open, { timeout: 30000 }).toMatchObject({ ...oneUnknown, unknown_can_change: 'until_unknown_settles_by' })
    const { issues, revision_history } = await site.tool('mango.newsletter.report', { campaign_id: draft.campaign_id }, 'reports:read')
    const timed = issues[0].still_open
    const { lookupWindowMs } = JSON.parse(resendBindings().MANGO_DELIVERY_POLICY_JSON!).resend
    const until = Date.parse(timed.unknown_settles_by)
    expect(until).toBe(Date.parse(revision_history.rows[0].last_handoff_started_at) + lookupWindowMs)
    expect(Date.parse(timed.look_again_at)).toBe((Math.ceil(until / minute) + 1) * minute)
    const paged = (from: number) => resend.reads.slice(from).some(row => row.path === '/emails' && row.after !== null)
    await expect.poll(() => paged(0), { timeout: 30000 }).toBe(true)
    return { draft, resend, before, open, timed, until, paged }
  }

  await newsletter([lookupReader], async site => {
    const { draft, resend, before, timed, until, paged } = await lostLookup(site)
    await site.api('/api/campaigns/' + draft.campaign_id + '/cancel', 'POST', {})
    await site.reopen()

    // The last tick inside the window still searches the original account.
    const tickAt = async (at: number) => {
      await site.advance(at - site.now())
      resend.setClock(site.now())
      await site.tick()
    }
    const reads = resend.reads.length
    await tickAt(until - minute)
    await expect.poll(() => paged(reads), { timeout: 30000 }).toBe(true)
    expect(await site.report(draft.campaign_id)).toMatchObject({
      state: 'cancelled',
      still_open: { ...oneUnknown, unknown_can_change: 'until_unknown_settles_by',
        unknown_settles_by: timed.unknown_settles_by, look_again_at: timed.look_again_at },
      results: { handoff_unknown: 1, outcome_unconfirmed: 0, failed: 0, accepted: 0, delivered: 0 },
    })

    // Expiry closes the lookup without evidence of acceptance or delivery.
    const searched = resend.reads.length
    await tickAt(until)
    const settled = {
      state: 'cancelled',
      still_open: { ...oneUnknown, copies_unknown: 0, unknown_can_change: null, unknown_settles_by: null, look_again_at: null },
      results: { handoff_unknown: 0, outcome_unconfirmed: 1, failed: 1, accepted: 0, delivered: 0, skipped: 0 },
    }
    await expect.poll(() => site.report(draft.campaign_id), { timeout: 30000 }).toMatchObject(settled)
    await tickAt(Date.parse(timed.look_again_at))
    const report = await successorReport(site, draft.campaign_id)
    expect(await report()).toMatchObject(settled)
    expect(resend.reads.slice(searched).some(row => /^\/(emails|webhooks)/.test(row.path))).toBe(false)
    // The clock jump can also trigger sender renewal mail to the owner.
    const copies = resend.attempts.slice(before).filter(({ body }) => body.headers?.['List-Unsubscribe'] || body.to.includes(lookupReader))
    expect(copies.length).toBe(1)
  }, { provider: 'resend', movableClock: true })

  // Losing the original account interrupts a separate, still-open lookup.
  await newsletter([lookupReader], async site => {
    const { draft, resend, before, open, timed } = await lostLookup(site)
    await site.reopen({ disconnectMail: true })
    const reads = resend.reads.length
    await site.tick()
    await expect.poll(open, { timeout: 30000 }).toMatchObject({ unknown_can_change: 'when_mail_account_is_restored' })
    const report = await successorReport(site, draft.campaign_id)
    const issue = await report()
    expect(issue.still_open).toMatchObject({ ...oneUnknown, unknown_can_change: 'when_mail_account_is_restored', unknown_settles_by: null, look_again_at: null })
    expect(issue.results).toMatchObject({ handoff_unknown: 1, accepted: 0, failed: 0, delivered: 0, outcome_unconfirmed: 0 })
    expect(issue.still_open.says).not.toBe(timed.says)
    expect(resend.reads.slice(reads).some(row => /^\/(emails|webhooks)/.test(row.path))).toBe(false)
    expect(resend.attempts.length - before).toBe(1)
  }, { provider: 'resend' })

  // Erasure ends both waits. Only one of the two copies reached the edge.
  const email = 'removed@example.test'
  await newsletter([email], async site => {
    const { contacts } = await site.api('/api/contacts/search?address=' + encodeURIComponent(email))
    const future = await site.draft({ send_at: sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00' })
    const before = site.edge.behavior.attempts.length
    expect((await site.send(commit(future))).result.structuredContent.scheduled).toBe(true)
    const lost = await site.draft()
    site.edge.loseResponseFor(email)
    expect((await site.send(commit(lost))).result.structuredContent.scheduled).toBe(true)
    await site.tick()
    await expect.poll(async () => (await site.report(lost.campaign_id)).still_open, { timeout: 30000 })
      .toMatchObject({ copies_unknown: 1, copies_leaving: 0 })
    await site.api('/api/campaigns/' + lost.campaign_id + '/cancel', 'POST', {})
    let { receipt } = await site.api('/api/contacts/' + contacts[0].id, 'DELETE')
    while (receipt.state === 'pending') receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    expect((await site.report(lost.campaign_id)).still_open).toMatchObject({ outcome_gaps: 1, outcomes_complete: false,
      copies_unknown: 0, rest_finished: true, look_again_at: null, unknown_can_change: null })
    await site.reopen()
    await site.tick()

    const revisions = [future, lost].map(({ campaign_id, revision_id }) => ({ campaign_id, revision_id }))
    const successor = await site.delegate('reports:read', { separateAgent: true })
    expect((await successor('mango.issues.compare', { revisions })).status).toBe(403)
    const read = async args => (await successor('mango.newsletter.report', args)).result.structuredContent
    const recent = await read({})
    const comparison = await site.tool('mango.issues.compare', { revisions }, 'reports:comparison')
    await ownerBrowser(page, site)
    for (const [index, { campaign_id, revision_id }] of revisions.entries()) {
      const attempts = campaign_id === lost.campaign_id ? 1 : 0
      const detail = await read({ campaign_id })
      const issue = detail.issues[0]
      const listed = recent.issues.find(row => row.campaign_id === campaign_id)
      const owner = await site.owner(campaign_id)
      const recipients = await site.api('/api/campaigns/' + campaign_id + '/recipients?revisionId=' + revision_id)
      expect(recipients.rows).toMatchObject([{ identityAvailable: false, contactId: null, destination: null, displayName: null }])
      await openPage(page, site.origin + '/app/campaigns/' + campaign_id + '/scheduled')
      await page.waitForLoadState('networkidle')
      const summary = page.locator('.overall-result')
      await expect(summary).toBeVisible()
      expect(detail.revision_history.rows).toMatchObject([{ revision_id, attempts, attempted: attempts }])
      expect(issue.results).toMatchObject({ revision_id, handoff_unknown: 0, accepted: 0, delivered: 0, skipped: 1 })
      expect(issue.results).not.toHaveProperty('uncertain_readers_url')
      expect(issue.results).not.toHaveProperty('unsent_readers_url')
      const coverage = { outcome_gaps: attempts, outcomes_complete: !attempts }
      expect(comparison.revisions[index].total).toMatchObject({ ...coverage, attempts, recorded_outcomes: 0 })
      for (const row of [issue, listed]) expect(row.still_open).toMatchObject({ ...coverage,
        copies_waiting: 0, copies_leaving: 0, copies_unknown: 0, rest_finished: true, look_again_at: null, unknown_can_change: null })
      expect(owner.results.steps[0]).toMatchObject({ outcomeGaps: attempts, outcomesComplete: !attempts, unclearCount: 0 })
      const warning = page.locator('.step-result__notes').getByRole('status')
      if (attempts) {
        await expect(warning).toBeVisible()
        await expect(warning.locator('strong')).toHaveText(String(attempts))
        await expect(summary).not.toContainText(/\b0\b.*\bsent\b/i)
      } else {
        await expect(warning).toHaveCount(0)
        expect(owner.results.steps[0].state).toBe('Completed')
      }
      const shown = await page.locator('main').innerText()
      const data = JSON.stringify([recent, detail, recipients, shown])
      expect([email, contacts[0].id, receipt.reference, site.marketing()[0].messageId].some(value => data.includes(value))).toBe(false)
    }
    await page.close()
    expect(site.edge.behavior.attempts.length - before).toBe(1)
    expect(site.marketing()).toHaveLength(1)
  })
})

test('[CAMP-009][SEND-008] a rate rejection after cancellation settles without a retry', async () => {
  await newsletter(['paced@example.test'], async site => {
    const other = await site.draft({ send_at: sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00' })
    expect((await site.send(commit(other))).result.structuredContent.scheduled).toBe(true)
    const draft = await site.draft()
    const { campaign_id, revision_id } = draft
    const args = commit(draft)
    const stop = { campaign_id, revision_id, ...fresh() }
    const cancel = () => site.tool('mango.issues.cancel', stop, 'campaigns:cancel')
    const { behavior } = site.edge
    const before = behavior.attempts.length
    behavior.refuse('paced@example.test', 429, 1, 1)
    const release = behavior.holdMarketingResponse()
    let receipt, cancellation
    try {
      receipt = (await site.send(args)).result.structuredContent
      await expect.poll(() => behavior.attempts.length, { timeout: 20000 }).toBe(before + 1)
      cancellation = await cancel()
      expect(cancellation.cancelled).toBe(true)
      expect((await site.report(campaign_id)).results).toMatchObject({ handoff_unknown: 1, skipped: 0 })
    } finally {
      release()
    }
    const settled = { revision_id, handoff_unknown: 0, skipped: 1, cancellation_skips: 1, queued: 0, held: 0, accepted: 0, failed: 0 }
    await expect.poll(async () => (await site.report(campaign_id)).results).toMatchObject(settled)
    await site.reopen()
    await site.tick()
    expect(await cancel()).toEqual(cancellation)
    expect((await site.send(args)).result.structuredContent).toEqual(receipt)
    expect(await site.report(campaign_id)).toMatchObject({ state: 'cancelled', results: settled })
    const { evidence } = await site.tool('mango.issues.eligibility', { campaign_id, revision_id }, 'reports:eligibility')
    expect(evidence.steps[0]).toMatchObject({ atDispatch: 1, pending: 0, recordedAcceptances: 0 })
    expect(await site.report(other.campaign_id)).toMatchObject({ state: 'scheduled',
      results: { revision_id: other.revision_id, queued: 1, cancellation_skips: 0 } })
    expect(behavior.attempts.slice(before).map(a => a.status)).toEqual([429])
  })
})

test('[CAMP-009][SEND-006] cancellation after refusal separates opt-out, uncertain acceptance and late events', async ({ page }) => {
  const readers = ['left', 'paced', 'limited', 'accepted', 'missing', 'lost'].map(name => name + '@example.test')
  await newsletter(readers, async site => {
    const { edge, queues } = site
    const draft = await site.draft()
    const { campaign_id, revision_id } = draft
    const ids = { campaign_id, revision_id }
    const results = async () => (await site.report(campaign_id)).results
    const step = async () => (await site.tool('mango.issues.eligibility', ids, 'reports:eligibility')).evidence.steps[0]
    queues.hold()
    expect((await site.send(commit(draft))).result.structuredContent.recipients).toBe(6)
    await site.optOut(readers[0])
    for (const address of readers.slice(1, 3)) edge.behavior.refuse(address, 429, 1, 1)
    edge.omitMessageIdFor(readers[4])
    edge.loseResponseFor(readers[5])
    const before = edge.behavior.attempts.length
    queues.release()
    await expect.poll(() => edge.behavior.attempts.length - before, { timeout: 30000 }).toBe(5)
    await expect.poll(results).toMatchObject({ queued: 2, held: 2, skipped: 1, cancellation_skips: 0, accepted: 2, handoff_unknown: 2 })
    // Two refused copies wait for their next try, so the time to look again follows it.
    const { still_open } = await site.report(campaign_id)
    const retry = await (await site.database('DB')).prepare("SELECT max(next_attempt_at) at FROM recipient_steps WHERE revision_id=? AND transport_disposition='queued'").bind(revision_id).first()
    expect(still_open).toMatchObject({ copies_waiting: 2, copies_unknown: 2, rest_finished: false, waiting_on: [] })
    expect(Date.parse(still_open.look_again_at)).toBeGreaterThan(Number(retry.at))
    expect(Date.parse(still_open.look_again_at)).toBeLessThan(Number(retry.at) + 5 * 60000)
    expect((await site.tool('mango.issues.cancel', { ...ids, ...fresh() }, 'campaigns:cancel')).cancelled).toBe(true)
    await site.reopen()
    await site.tick()
    const stopped = { revision_id, recipients: 6, queued: 0, held: 0, skipped: 3, cancellation_skips: 2, failed: 0 }
    expect(await results()).toMatchObject({ ...stopped, handoff_unknown: 2, accepted: 2, accepted_recipients: 2,
      accepted_handoff_unknown: 1, unresolved: 2, delivered: 0,
      skip_reasons: [{ code: 'cancelled', count: 2 }, { code: 'reader_left_out', count: 1 }] })
    const checks = { checked: 6, atDispatch: 5, observed: { permission: 1, eligible: 5 } }
    expect(await step()).toMatchObject({ ...checks, pending: 2, recordedAcceptances: 2 })
    const lost = site.marketing().find(send => send.to === readers[5])
    await site.notify(lost, ['delivered'])
    await site.notify(lost, ['delivered'])
    expect(await results()).toMatchObject({ ...stopped, handoff_unknown: 1, accepted: 2, accepted_recipients: 2,
      delivered: 1, delivered_without_recorded_acceptance: 1 })
    expect(await step()).toMatchObject({ ...checks, pending: 1, recordedAcceptances: 2 })
    await site.notify(lost, ['processed'])
    await site.notify(lost, ['processed'])
    await site.notify(site.marketing().find(send => send.to === readers[4]), ['processed'])
    await site.tick()
    expect(await results()).toMatchObject({ ...stopped, handoff_unknown: 0, accepted: 3, accepted_recipients: 3,
      accepted_handoff_unknown: 0, unresolved: 2, delivered: 1, delivered_without_recorded_acceptance: 0 })
    expect(await step()).toMatchObject({ ...checks, pending: 0, recordedAcceptances: 3 })
    await site.reopen()
    const successor = await site.delegate('reports:read', { separateAgent: true })
    const report = (await successor('mango.newsletter.report', { campaign_id })).result.structuredContent
    expect(report.issues[0]).toMatchObject({ state: 'cancelled', results: { ...stopped, delivered: 1 } })
    await ownerBrowser(page, site)
    await openPage(page, site.origin + '/app/campaigns/' + campaign_id + '/scheduled')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('[data-disposition="delivered"] dd')).toHaveText('1')
    const summary = page.locator('.overall-result')
    await expect(summary).toContainText(/\b1\b.*deliver/i)
    await expect(summary).not.toContainText(/\b0\b.*\bsent\b/i)
    await expect(page.locator('.step-result__notes').getByRole('status')).toHaveCount(0)
    await page.close()
    expect(site.marketing()).toHaveLength(3)
    expect(report.issues[0].still_open).toMatchObject({ outcome_gaps: 0, outcomes_complete: true, copies_unknown: 0 })
    expect(edge.behavior.attempts.slice(before).map(a => a.to).sort()).toEqual(readers.slice(1).sort())
  })
})
