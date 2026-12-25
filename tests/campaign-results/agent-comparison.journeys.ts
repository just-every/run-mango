import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { commit, error, independentSteps, newsletter } from './agent-newsletter'
import { delegate, delegated, enable, plan, scope } from './delegation'
import { isolatedReturn, observations } from './comparison-observations'
import { withWorkerBuilds } from './worker-builds'

const compare = 'mango.issues.compare'
const access = 'reports:comparison'
const readers = ['a','b','c','d','e','f'].map(name => name + '@example.test')
const ids = ({ campaign_id, revision_id }) => ({ campaign_id, revision_id })

test('[AUD-004][AUD-005][EXP-001][SEND-004] compare seven attempts across two issues or one approved revision', async () => {
  // Each copy has its own 429, real retry, receipt and private evidence files.
  await independentSteps([
    ['a second issue during the subject wait takes the remaining frequency window', competingIssues],
    ['seven attempts reach six recipients on one approved revision', singleIssue],
  ])
})

async function competingIssues() {
  await newsletter(readers, async site => {
    const log = observations(site, 'sample', readers.length)
    await enable(site)
    const first = await site.draft({
      subject_test: { ...plan, durationMinutes: 2 }, tracking_enabled: true,
      body_html: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>',
    })
    const read = async (...revisions) => (await site.tool(compare, { revisions }, access)).revisions
    expect(await read(ids(first))).toEqual([null])
    const before = site.edge.behavior.attempts.length
    site.queues.hold()
    const receipt = await site.tool(delegate, delegated(await site.review(first.campaign_id)), scope)
    expect(receipt).toMatchObject({ scheduled: true, recipients: 6 })
    expect(await read(ids(first))).toMatchObject([{ at_approval: 6, total: { checked: 0, eligible_at_first_check: null },
      subject_test: { sample: { frozen: 3 }, variants: [{ variant: 0, frozen: 2 }, { variant: 1, frozen: 1 }],
        remainder: { frozen: 3, attempts: 0 }, waiting_for_winner: 3 } }])
    site.queues.release()
    await site.tick()
    const sample = { frozen: 3, checked: 3, eligible_at_first_check: 3, attempted: 3, attempts: 3,
      outcomes_complete: true, refusals: 0, accepted_recipients: 3 }
    await expect.poll(() => read(ids(first)), { timeout: 20000 }).toMatchObject([{ subject_test: { sample } }])
    const cutoff = (await site.report(first.campaign_id)).results.subject_test.cutoff
    const second = await site.draft({ subject: 'A different bulletin' })
    const pair = () => read(ids(first), ids(second))
    expect(error(await site.call(compare, { revisions: [ids(first), { campaign_id: second.campaign_id }] }, access))).toBe('invalid_arguments')
    expect(await read({ ...ids(first), revision_id: second.revision_id }, ids(second))).toEqual([null, null])
    const rejected = readers.find(address => !site.marketing().some(send => send.to === address))!
    const decision = await log.capture('before competing approval', [ids(first), ids(second)])
    expect(decision.revisions).toMatchObject([{ subject_test: { sample, waiting_for_winner: 3 } }, null])
    log.script('refuse one competing request with 429 once, then accept')
    site.edge.behavior.refuse(rejected, 429, 1, 1)
    expect((await site.send(commit(second))).result.structuredContent).toMatchObject({ scheduled: true, recipients: 3 })
    await site.tick()
    const waiting = { ...ids(first), at_approval: 6, total: { accepted_recipients: 3, eligible_at_first_check: null },
      subject_test: { sample, waiting_for_winner: 3, remainder: { checked: 0, attempts: 0 } } }
    const competing = { ...ids(second), at_approval: 3, approval_frequency: 3, subject_test: null }
    await expect.poll(pair, { timeout: 20000 }).toMatchObject([waiting, { ...competing,
      total: { checked: 3, passed: 3, attempts: 3, refusals: 1, queued: 1, accepted_recipients: 2 } }])
    const settled = { ...competing, total: { attempted: 3, retried: 1, accepted_after_refusal: 1, attempts: 4, recorded_outcomes: 4,
      outcomes_complete: true, refusals: 1, failed: 0, handoff_unknown: 0, accepted_recipients: 3 } }
    await expect.poll(async () => { await site.tick(); return pair() },
      { intervals: [5000], timeout: 85000 }).toMatchObject([waiting, settled])
    expect((await log.capture('before cutoff', [ids(first), ids(second)])).revisions).toMatchObject([waiting, settled])
    expect(Date.now()).toBeLessThan(Date.parse(cutoff))
    await site.reopen()
    await wait(Math.max(1, Date.parse(cutoff) - Date.now() + 300))
    await site.tick()
    await expect.poll(pair, { timeout: 20000 }).toMatchObject([{ ...ids(first),
      total: { frozen: 6, checked: 6, eligible_at_first_check: 3, frequency_exclusions: 3, attempts: 3, accepted_recipients: 3 },
      subject_test: { sample, waiting_for_winner: 0, remainder: { frozen: 3, frequency_exclusions: 3,
        eligible_at_first_check: 0, attempts: 0, accepted_recipients: 0 } } }, settled])
    const final = await log.capture('after cutoff', [ids(first), ids(second)])
    expect(final.revisions[0].subject_test.remainder.frequency_exclusions).toBe(3)
    expect(decision.revisions[0].subject_test.remainder.checked).toBe(0)
    await log.verify()
    // Only the synthetic network edge checks disjointness. The manager sees no join.
    const attempts = site.edge.behavior.attempts.slice(before)
    expect(attempts).toHaveLength(7)
    expect(attempts.filter(row => row.to === rejected).map(row => row.status)).toEqual([429, 202])
    expect(attempts.filter(row => row.status === 202).map(row => row.to).sort()).toEqual(readers)
  })
}

test('[SEND-006][SURFACE-007] retained evidence separates lost responses, ID-less acceptance and later delivery', async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  const options = { handoffsPerMinute: 20 }
  if (previous) return withWorkerBuilds(previous, verifyTransport, { readers: readers.slice(0, 3), ...options })
  await independentSteps([
    ['reconcile one issue and preserve earlier observations', () => newsletter(readers.slice(0, 3), site => verifyTransport(site), options)],
    ['compare three approved issues in one private snapshot', compareThree],
  ])
})

async function compareThree() {
  await newsletter(readers.slice(0, 4), async site => {
    const log = observations(site, 'three', 4)
    const tools = await site.tools(access)
    expect(tools).toMatchObject([{ name: compare, annotations: { readOnlyHint: true } }])
    const [{ inputSchema, outputSchema }] = tools
    const limit = inputSchema.properties.revisions.maxItems
    expect(outputSchema.properties.revisions.maxItems).toBe(limit)

    await enable(site)
    const harvest = await site.draft({
      subject_test: { ...plan, durationMinutes: 10 }, tracking_enabled: true,
      body_html: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>',
    })
    expect((await site.tool(delegate, delegated(await site.review(harvest.campaign_id)), scope)).scheduled).toBe(true)
    const settle = async (issue, expected) => {
      await site.tick()
      await expect.poll(async () => (await site.report(issue.campaign_id)).results, { timeout: 20000 }).toMatchObject(expected)
    }
    await settle(harvest, { accepted: 2 })
    const market = await site.draft({ subject: 'Market hours' })
    expect((await site.send(commit(market))).result.structuredContent.scheduled).toBe(true)
    await settle(market, { accepted: 2 })
    await site.signup(readers[4])
    const weekly = await site.draft({ subject: 'Weekly specials' })
    log.script('refuse the weekly issue once')
    site.edge.behavior.refuse(readers[4], 400, 1)
    expect((await site.send(commit(weekly))).result.structuredContent.scheduled).toBe(true)
    await settle(weekly, { failed: 1 })

    // Request order differs from approval order. Each variant stays with its own issue.
    const revisions = [market, harvest, weekly].map(ids)
    const { revisions: rows } = await log.capture('three approved sends', revisions)
    expect(rows).toMatchObject([
      { ...ids(market), total: { frozen: 2, attempts: 2, accepted_recipients: 2 }, subject_test: null },
      { ...ids(harvest), total: { frozen: 4, attempts: 2 }, subject_test: {
        variants: [0, 1].map(variant => ({ variant, accepted_recipients: 1 })),
        waiting_for_winner: 2, remainder: { attempts: 0 } } },
      { ...ids(weekly), total: { attempts: 1, refusals: 1, accepted_recipients: 0 }, subject_test: null },
    ])
    const missing = { ...ids(harvest), revision_id: market.revision_id }
    const gap = await log.capture('missing middle', [ids(market), missing, ids(weekly)])
    expect(gap.revisions).toEqual([rows[0], null, rows[2]])

    const extra = () => ({ ...ids(weekly), revision_id: crypto.randomUUID() })
    const full = [...revisions, ...Array.from({ length: limit - revisions.length }, extra)]
    expect((await site.tool(compare, { revisions: full }, access)).revisions)
      .toEqual([...rows, ...full.slice(rows.length).map(() => null)])
    for (const invalid of [[], [...full, extra()], [ids(market), ids(weekly), ids(market)]]) {
      const refused = await site.call(compare, { revisions: invalid }, access)
      expect(error(refused)).toBe('invalid_arguments')
      expect(refused.result?.structuredContent).toBeUndefined()
    }
    await log.verify()
  })
}

async function verifyTransport(site, upgrade?, rollback?) {
  const log = observations(site, upgrade ? 'retained' : 'fresh', 3)
  const issue = await site.draft()
  const args = { revisions: [ids(issue)] }
  const read = async () => (await site.tool(compare, args, access)).revisions[0]
  const absent = async () => {
    expect(await site.tools(access)).toEqual([])
    expect(error(await site.call(compare, args, access))).toBe('tool_not_found')
  }
  if (upgrade) await absent()
  log.script('one lost response, one 202 without ID, one 400')
  site.edge.loseResponseFor(readers[0])
  site.edge.omitMessageIdFor(readers[1])
  site.edge.behavior.refuse(readers[2], 400, 1)
  const before = site.edge.behavior.attempts.length
  const schedule = commit(issue)
  const receipt = (await site.send(schedule)).result.structuredContent
  expect(receipt.scheduled).toBe(true)
  await site.tick()
  await expect.poll(async () => (await site.report(issue.campaign_id)).results, { timeout: 20000 })
    .toMatchObject({ accepted: 1, handoff_unknown: 2, failed: 1 })
  const eligibility = async () => (await site.tool('mango.issues.eligibility', ids(issue), 'reports:eligibility')).evidence
  const baseline = await eligibility()
  expect(baseline).toMatchObject({ atApproval: 3, steps: [{ checked: 3, atDispatch: 3, recordedAcceptances: 1 }] })
  expect(baseline.steps[0]).not.toHaveProperty('attempts')
  if (upgrade) {
    await absent()
    await upgrade()
  }
  expect(await eligibility()).toEqual(baseline)
  const observed = { attempts: 3, attempted: 3, refusals: 1, failed: 1, eligible_at_first_check: 3,
    unknown_outcomes: 2, outcomes_complete: true, handoff_unknown: 2, accepted_unknown: 1, unknown_without_acceptance: 1,
    accepted_recipients: 1, accepted_after_pass: 1, accepted_without_check: 0 }
  await expect.poll(read).toMatchObject({ ...ids(issue), total: observed })
  const snapshot = await log.capture('before reconciliation', args.revisions)
  const original = snapshot.revisions[0]
  expect(snapshot.as_of).toMatch(/Z$/)
  const attempts = site.edge.behavior.attempts.slice(before)
  expect(attempts.map(a => a.status).sort()).toEqual([202, 202, 400])
  expect(attempts.every(a => a.at <= Date.parse(snapshot.as_of))).toBe(true)
  expect(site.marketing().map(a => a.outcome).sort()).toEqual(['accepted', 'lost'])
  const denied = await site.call(compare, args, 'reports:eligibility reports:read')
  expect(error(denied)).toBe('insufficient_scope')
  expect(denied.result?.structuredContent).toBeUndefined()
  expect(JSON.stringify(denied.body)).not.toMatch(/first_attempt_window|accepted_recipients|handoff_unknown/)
  const send = i => site.marketing().find(row => row.to === readers[i])
  expect(site.edge.transport.slice(before).map(row => row.outcome).sort()).toEqual(['202 without ID', '400', 'lost'])
  // An approved read must observe new evidence on collection, while
  // retaining the same authority, arguments and original receipt.
  const automatic = { id: 'all', class: '*', do: 'autonomous' }
  await site.policy([automatic, { id: 'hold', class: 'standard', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
  const held = await site.call(compare, args, access)
  expect(held.result.resultType).toBe('input_required')
  expect(held.result.structuredContent).toBeUndefined()
  expect((await site.decide(held)).body.approval.state).toBe('executed')
  const resume = () => site.call(compare, args, access, held.result.requestState)
  const first = (await resume()).result
  const receiptKey = 'com.runeditrun/receipt'
  expect(first._meta[receiptKey].decision_id).toBe(held.decision.id)
  expect(first.structuredContent.revisions).toEqual(snapshot.revisions)
  log.script('duplicate signed delivery for lost response')
  await site.notify(send(0), ['delivered', 'delivered'])
  const fresh = (await resume()).result
  expect(fresh._meta[receiptKey]).toEqual(first._meta[receiptKey])
  expect(Date.parse(fresh.structuredContent.as_of)).toBeGreaterThan(Date.parse(first.structuredContent.as_of))
  await site.policy([automatic])
  const delivered = await log.capture('delivery before acceptance', args.revisions)
  expect(fresh.structuredContent.revisions).toEqual(delivered.revisions)
  expect(delivered.revisions[0]).toMatchObject({ total: { attempts: 3, delivered: 1, delivered_without_recorded_acceptance: 1,
    handoff_unknown: 1, accepted_recipients: 1 } })
  log.script('duplicate signed processing for both uncertain attempts')
  for (const i of [0, 1]) await site.notify(send(i), ['processed', 'processed'])
  const settled = await log.capture('after reconciliation', args.revisions)
  if (rollback) await isolatedReturn(site, issue, rollback, upgrade)
  else await site.reopen()
  expect(await read()).toEqual(settled.revisions[0])
  expect((await site.send(schedule)).result.structuredContent).toEqual(receipt)
  const final = { attempts: 3, accepted_recipients: 2, delivered: 1, delivered_without_recorded_acceptance: 0,
    handoff_unknown: 0, accepted_unknown: 0, refusals: 1 }
  expect(await read()).toMatchObject({ approved_at: original.approved_at,
    total: { ...final, first_attempt_window: original.total.first_attempt_window } })
  const db = await site.database('DB')
  const { results } = await db.prepare('SELECT id,contact_id,contact_identity_key FROM recipient_steps WHERE revision_id=?')
    .bind(issue.revision_id).all()
  const serialized = JSON.stringify(await read())
  expect(serialized).not.toMatch(/@|Synthetic provider rejection|mango_handoff_key|provider_message_id/)
  expect(results.some(row => Object.values(row).some(value => serialized.includes(String(value))))).toBe(false)
  const { contacts } = await site.api('/api/contacts/search?address=' + encodeURIComponent(readers[0]))
  let { receipt: erased } = await site.api('/api/contacts/' + contacts[0].id, 'DELETE')
  while (erased.state === 'pending') erased = (await site.api('/api/audience/erasures/' + erased.reference + '/resume', 'POST')).receipt
  expect(erased.state).toBe('complete')
  const redacted = await read()
  expect(redacted).toMatchObject({ total: { ...final, outcomes_complete: false, outcome_gaps: 1 } })
  expect(results.some(row => Object.values(row).some(value => JSON.stringify(redacted).includes(String(value))))).toBe(false)
  expect(site.edge.behavior.attempts.length - before).toBe(3)
  const later = await log.capture('after erasure', args.revisions)
  expect(Date.parse(later.as_of)).toBeGreaterThan(Date.parse(snapshot.as_of))
  expect(original.total).toMatchObject(observed)
  await test.step('pending signups disclose no confirmation transport outcome', async () => {
    await verifyConfirmations(site, log)
    await log.verify()
    expect((await read()).total).toEqual(redacted.total)
  })
}

// Keep the independent loopback observations out of the manager response.
// A scripted lost reply also has nominal status 202 at the edge.
async function verifyConfirmations(site, log) {
  const { edge, api, request, origin } = site
  const [accepted, rejected, lost] = readers.slice(3)
  log.script('confirmation acceptance, immediate paced signup, duplicate, 400 and lost response')
  edge.behavior.refuse(rejected, 400, 1)
  edge.loseResponseFor(lost)
  const { disclosure } = await api('/subscribe/info')
  const submissions: { path: string; expected: string; attempts: number }[] = []
  const submit = async (email: string, expected: 'accepted' | 'rejected' | 'lost' | 'duplicate' | 'paced') => {
    if (expected !== 'paced') await site.waitForHandoff()
    const before = edge.behavior.attempts.length
    const start = Date.now()
    const response = await request(origin + '/subscribe', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.61' },
      body: JSON.stringify({ email, consent: true, disclosure }),
    })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({ status: 'confirmation-required' })
    const end = Date.now()
    const { contacts } = await api('/api/contacts/search?address=' + encodeURIComponent(email))
    expect(contacts).toMatchObject([{ email, emailStatus: 'pending' }])
    const arrivals = edge.behavior.attempts.slice(before)
    expect(arrivals).toHaveLength(expected === 'duplicate' || expected === 'paced' ? 0 : 1)
    log.signup(start, end, response.status, arrivals.length)
    submissions.push({ path: '/api/contacts/' + contacts[0].id, expected, attempts: arrivals.length })
    if (!arrivals.length) return
    const [arrival] = arrivals
    expect(arrival.at).toBeGreaterThanOrEqual(start)
    expect(arrival.at).toBeLessThanOrEqual(end)
    expect(arrival.to).toBe(email)
    expect(arrival.status).toBe(expected === 'rejected' ? 400 : 202)
    const replies = edge.sends.filter(row => row.to === email)
    expect(replies.map(row => row.outcome)).toEqual(expected === 'rejected' ? [] : [expected])
    if (replies.length) expect(replies[0].body.headers?.['List-Unsubscribe']).toBeUndefined()
  }
  await submit(accepted, 'accepted')
  await submit('slot@example.test', 'paced')
  await submit(accepted, 'duplicate')
  await submit(rejected, 'rejected')
  await submit(lost, 'lost')

  // Keep private evidence calls out of the three-second pacing interval.
  for (const { path, expected, attempts } of submissions) {
    if (expected === 'duplicate') continue
    const { consent } = await api(path)
    expect(consent).toHaveLength(1)
    const { list_ref, subscriber_ref } = await api(path + '/confirmation-reference/' + consent[0].id + '?' + new URLSearchParams(site.reader))
    const pair = { list_ref, subscriber_ref }
    expect(await site.status('mango.subscribers.confirmation', pair, access)).toBe(403)
    const evidence = await site.tool('mango.subscribers.confirmation', pair, 'confirmations:read')
    const transport = expected === 'lost' ? 'uncertain' : expected === 'paced' ? 'deferred' : expected
    expect(evidence).toMatchObject({ transport, attempts, confirmed_at: null })
  }
}

async function singleIssue() {
  await newsletter(readers, async site => {
    const issue = await site.draft()
    const args = { revisions: [ids(issue)] }
    const total = async () => (await site.tool(compare, args, access)).revisions[0].total
    const log = observations(site, 'retry', readers.length)
    const { behavior } = site.edge
    const before = behavior.attempts.length
    log.script('one 429, then accept')
    behavior.refuse(readers[0], 429, 1, 1)
    const schedule = commit(issue)
    const receipt = (await site.send(schedule)).result.structuredContent
    expect(receipt).toMatchObject({ scheduled: true, recipients: 6 })
    await site.tick()
    const first = { frozen: 6, eligible_at_first_check: 6, attempted: 6, refusals: 1, failed: 0 }
    await expect.poll(total, { timeout: 20000 }).toMatchObject({ ...first,
      queued: 1, attempts: 6, accepted_recipients: 5, accepted_after_refusal: 0 })
    const initial = await log.capture('while queued for retry', args.revisions)
    const window = initial.revisions[0].total.first_attempt_window
    expect(Date.parse(window.earliest)).toBeLessThan(Date.parse(window.latest))
    await expect.poll(async () => { await site.tick(); return total() },
      { intervals: [5000], timeout: 85000 }).toMatchObject({ ...first,
      queued: 0, attempts: 7, first_attempt_window: window, recorded_outcomes: 7, outcomes_complete: true,
      retried: 1, accepted_recipients: 6, accepted_after_refusal: 1, handoff_unknown: 0 })
    await site.reopen()
    expect((await site.send(schedule)).result.structuredContent).toEqual(receipt)
    expect(await total()).toMatchObject({ attempts: 7, refusals: 1, accepted_recipients: 6 })
    expect((await log.capture('after retry', args.revisions)).revisions[0].total.attempts).toBe(7)
    expect(initial.revisions[0].total.attempts).toBe(6)
    await log.verify()
    expect(behavior.attempts.length - before).toBe(7)
    expect(site.marketing().map(send => send.to).sort()).toEqual(readers)
  })
}

for (const timing of ['lost', 'paced', 'ID-less 202']) {
  test('[AUD-004][AUD-007][SEND-006] unresolved and ID-less handoffs protect competing approvals and paced work: ' + timing, async () => {
    await newsletter([readers[0]], async site => {
      const paced = timing === 'paced'
      const idless = timing === 'ID-less 202'
      const log = observations(site, timing, 1)
      const first = await site.draft()
      const second = await site.draft({ subject: 'A competing newsletter' })
      const both = [ids(first), ids(second)]
      const read = async () => (await site.tool(compare, { revisions: both }, access)).revisions
      const before = site.edge.behavior.attempts.length
      const competing = '/api/campaigns/' + second.campaign_id
      const passed = { frozen: 1, eligible_at_first_check: 1, attempts: 0, attempted: 0,
        accepted_recipients: 0, frequency_exclusions: 0, queued: 1, handoff_unknown: 0, first_attempt_window: null }
      if (paced) {
        // Freeze and pass *before* the loss. The signup confirmation owns
        // this slot. Pause while queued so the other issue goes first.
        expect((await site.send(commit(second))).result.structuredContent).toMatchObject({ scheduled: true, recipients: 1 })
        await site.tick()
        await expect.poll(read, { timeout: 20000 }).toMatchObject([null, { total: passed }])
        await site.api(competing + '/pause', 'POST', {})
        expect((await log.capture('paced before loss', both)).revisions[1].total).toMatchObject(passed)
        expect(site.edge.behavior.attempts.length).toBe(before)
      }
      await site.waitForHandoff()
      log.script(idless ? '202 without ID' : 'lose response')
      if (idless) site.edge.omitMessageIdFor(readers[0])
      else site.edge.loseResponseFor(readers[0])
      expect((await site.send(commit(first))).result.structuredContent.scheduled).toBe(true)
      const initial = { frozen: 1, eligible_at_first_check: 1, attempts: 1, refusals: 0,
        accepted_recipients: Number(idless), delivered: 0, handoff_unknown: 1,
        accepted_unknown: Number(idless), unknown_without_acceptance: Number(!idless), unknown_outcomes: 1 }
      await expect.poll(async () => { await site.tick(); return (await read())[0] }, { timeout: 20000 })
        .toMatchObject({ total: initial })
      const [send] = site.marketing()
      const decision = await log.capture('before competing review or resume', both)
      expect(decision.note).toMatch(/first check times.*unknown/i)
      expect(decision.note).toMatch(/outcomes.*approval.*attempt.*unknown/i)
      const [snapshot] = decision.revisions
      const { approved_at, total: { first_attempt_window } } = snapshot
      expect(first_attempt_window.earliest).toBe(first_attempt_window.latest)
      expect(Date.parse(approved_at)).toBeLessThanOrEqual(Date.parse(first_attempt_window.earliest))
      expect(Date.parse(first_attempt_window.latest)).toBeLessThanOrEqual(send.at)
      expect(site.edge.transport.slice(before).map(row => row.outcome)).toEqual([idless ? '202 without ID' : 'lost'])
      await site.reopen()
      if (!paced) {
        const current = await site.review(second.campaign_id)
        expect(current).toMatchObject({ eligible_recipients: 0, audience: { excluded_count: 1 } })
        // An unknown outcome counts as received for the limit, so both have a time to wait for.
        const held = current.blockers.find(row => row.check === 'audience.eligible')
        expect(held.says).toMatch(/1 messaged too recently.*after \d{4}-\d\d-\d\d \d\d:\d\d \([\w/]+\)/)
        if (idless) expect(held.says).not.toContain('outcome is unknown')
        else expect(held.says).toContain('1 had an earlier email whose outcome is unknown. It counts as received here and is never sent again.')
        expect(held.next_step).toMatch(/later send time does not clear it/)
        const { token } = await site.api('/api/settings/integrations', 'POST', { name: 'CRM', scopes: ['clicks:read'] })
        const clicks = await site.request(site.origin + '/api/integrations/v1/campaigns/' + first.campaign_id + '/clicks',
          { headers: { Authorization: 'Bearer ' + token } })
        expect(await clicks.json()).toMatchObject({ coverage: idless ? 'tracking_off' : 'no_acceptance', clickers: null, unnamedClicks: null })
        expect(error(await site.send(commit(second)))).toBe('approval_evidence_changed')
        expect((await site.send(commit(current))).result.structuredContent.scheduled).toBe(false)
        expect(await read()).toEqual([snapshot, null])
      } else {
        await site.api(competing + '/resume', 'POST', {})
        await expect.poll(async () => { await site.tick(); return read() }, { timeout: 20000 })
          .toMatchObject([snapshot, { total: { ...passed, frequency_exclusions: 1, skipped: 1, queued: 0 } }])
      }
      const [unchanged, other] = (await log.capture('before late events', both)).revisions
      expect(unchanged).toEqual(snapshot)
      if (!idless) {
        const delivered = { ...initial, unknown_outcomes: 0, first_attempt_window, delivered: 1,
          delivered_without_recorded_acceptance: 1, handoff_unknown: 0, unknown_without_acceptance: 0 }
        log.script('signed delivery')
        await site.notify(send, ['delivered'])
        expect((await log.capture('before processing', both)).revisions).toMatchObject([{ approved_at, total: delivered }, other])
        log.script('signed processing')
        await site.notify(send, ['processed'])
        const settled = { ...delivered, accepted_recipients: 1, delivered_without_recorded_acceptance: 0 }
        await expect.poll(async () => { await site.tick(); return read() }, { timeout: 20000 })
          .toMatchObject([{ approved_at, total: settled }, other])
        expect((await log.capture('after reconciliation', both)).revisions[1]).toEqual(other)
      }
      expect(Date.now() - send.at).toBeLessThan(86400000)
      expect(site.edge.behavior.attempts.length - before).toBe(1)
      await log.verify()
      await site.stop()
      expect(await site.status(compare, { revisions: both }, access)).toBe(401)
    }, { handoffsPerMinute: timing === 'paced' ? 5 : 120 })
  })
}
