import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { commit, error, newsletter } from './agent-newsletter'
import { delegate, delegated, enable, plan, scope } from './delegation'
import { withWorkerBuilds } from './worker-builds'

const compare = 'mango.issues.compare'
const access = 'reports:comparison'
const readers = ['a','b','c','d','e','f'].map(name => name + '@example.test')
const ids = ({ campaign_id, revision_id }) => ({ campaign_id, revision_id })

test('[AUD-004][EXP-001][SEND-004] a second issue during the subject wait takes the remaining frequency window', async () => {
  await newsletter(readers, async site => {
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
    expect(Date.now()).toBeLessThan(Date.parse(cutoff))
    await site.reopen()
    await wait(Math.max(1, Date.parse(cutoff) - Date.now() + 300))
    await site.tick()
    await expect.poll(pair, { timeout: 20000 }).toMatchObject([{ ...ids(first),
      total: { frozen: 6, checked: 6, eligible_at_first_check: 3, frequency_exclusions: 3, attempts: 3, accepted_recipients: 3 },
      subject_test: { sample, waiting_for_winner: 0, remainder: { frozen: 3, frequency_exclusions: 3,
        eligible_at_first_check: 0, attempts: 0, accepted_recipients: 0 } } }, settled])
    // Only the synthetic network edge checks disjointness. The manager sees no join.
    const attempts = site.edge.behavior.attempts.slice(before)
    expect(attempts).toHaveLength(7)
    expect(attempts.filter(row => row.to === rejected).map(row => row.status)).toEqual([429, 202])
    expect(attempts.filter(row => row.status === 202).map(row => row.to).sort()).toEqual(readers)
  })
})

test('[SEND-006][SURFACE-007] retained evidence separates lost responses, ID-less acceptance and later delivery', async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (previous) return withWorkerBuilds(previous, verifyTransport, { readers: readers.slice(0, 3) })
  await newsletter(readers.slice(0, 3), site => verifyTransport(site))
})

async function verifyTransport(site, upgrade?, rollback?) {
  const issue = await site.draft()
  const args = { revisions: [ids(issue)] }
  const read = async () => (await site.tool(compare, args, access)).revisions[0]
  const absent = async () => {
    expect(await site.tools(access)).toEqual([])
    expect(error(await site.call(compare, args, access))).toBe('tool_not_found')
  }
  if (upgrade) await absent()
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
  if (upgrade) await upgrade()
  expect(await eligibility()).toEqual(baseline)
  const observed = { attempts: 3, attempted: 3, refusals: 1, failed: 1, eligible_at_first_check: 3,
    unknown_outcomes: 2, outcomes_complete: true, handoff_unknown: 2, accepted_unknown: 1, unknown_without_acceptance: 1,
    accepted_recipients: 1, accepted_after_pass: 1, accepted_without_check: 0 }
  await expect.poll(read).toMatchObject({ ...ids(issue), total: observed })
  const snapshot = await site.tool(compare, args, access)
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
  if (rollback) { await rollback(); await absent() }
  await site.notify(send(0), ['delivered', 'delivered'])
  if (upgrade) await upgrade()
  expect(await read()).toMatchObject({ total: { attempts: 3, delivered: 1, delivered_without_recorded_acceptance: 1,
    handoff_unknown: 1, accepted_recipients: 1 } })
  for (const i of [0, 1]) await site.notify(send(i), ['processed', 'processed'])
  await site.reopen()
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
  const later = await site.tool(compare, args, access)
  expect(Date.parse(later.as_of)).toBeGreaterThan(Date.parse(snapshot.as_of))
  expect(original.total).toMatchObject(observed)
  await test.step('pending signups disclose no confirmation transport outcome', async () => {
    await verifyConfirmations(site)
    expect((await read()).total).toEqual(redacted.total)
  })
}

// Keep the independent loopback observations out of the manager response.
// A scripted lost reply also has nominal status 202 at the edge.
async function verifyConfirmations(site) {
  const { edge, api, request, origin } = site
  const [accepted, rejected, lost] = readers.slice(3)
  edge.behavior.refuse(rejected, 400, 1)
  edge.loseResponseFor(lost)
  const submit = async (email: string, expected: 'accepted' | 'rejected' | 'lost' | 'duplicate') => {
    await site.waitForHandoff()
    const { disclosure } = await api('/subscribe/info')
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
    expect(contacts).toMatchObject([{ emailStatus: 'pending' }])
    const arrivals = edge.behavior.attempts.slice(before)
    expect(arrivals).toHaveLength(expected === 'duplicate' ? 0 : 1)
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
  await submit(accepted, 'duplicate')
  await submit(rejected, 'rejected')
  await submit(lost, 'lost')
}

test('[SEND-004][AUD-005] seven attempts reach six recipients on one approved revision', async () => {
  await newsletter(readers, async site => {
    const issue = await site.draft()
    const args = { revisions: [ids(issue)] }
    const total = async () => (await site.tool(compare, args, access)).revisions[0].total
    const { behavior } = site.edge
    const before = behavior.attempts.length
    behavior.refuse(readers[0], 429, 1, 1)
    const schedule = commit(issue)
    const receipt = (await site.send(schedule)).result.structuredContent
    expect(receipt).toMatchObject({ scheduled: true, recipients: 6 })
    await site.tick()
    const first = { frozen: 6, eligible_at_first_check: 6, attempted: 6, refusals: 1, failed: 0 }
    await expect.poll(total, { timeout: 20000 }).toMatchObject({ ...first,
      queued: 1, attempts: 6, accepted_recipients: 5, accepted_after_refusal: 0 })
    const window = (await total()).first_attempt_window
    expect(Date.parse(window.earliest)).toBeLessThan(Date.parse(window.latest))
    await expect.poll(async () => { await site.tick(); return total() },
      { intervals: [5000], timeout: 85000 }).toMatchObject({ ...first,
      queued: 0, attempts: 7, first_attempt_window: window, recorded_outcomes: 7, outcomes_complete: true,
      retried: 1, accepted_recipients: 6, accepted_after_refusal: 1, handoff_unknown: 0 })
    await site.reopen()
    expect((await site.send(schedule)).result.structuredContent).toEqual(receipt)
    expect(await total()).toMatchObject({ attempts: 7, refusals: 1, accepted_recipients: 6 })
    expect(behavior.attempts.length - before).toBe(7)
    expect(site.marketing().map(send => send.to).sort()).toEqual(readers)
  })
})

test('[AUD-004][AUD-007][SEND-006] competing issues use the evidence available before or after pacing', async () => {
  for (const timing of ['after acceptance', 'during pacing', 'ID-less 202']) {
    await test.step(timing, () => newsletter([readers[0]], async site => {
      const paced = timing === 'during pacing'
      const idless = timing === 'ID-less 202'
      const first = await site.draft()
      // Prepare both drafts before the timed window. Approval still follows
      // the first lost reply, with a fresh check of the competing audience.
      const competing = () => site.draft({ subject: 'A competing newsletter' })
      const prepared = paced ? await competing() : undefined
      await site.waitForHandoff()
      if (idless) site.edge.omitMessageIdFor(readers[0])
      else site.edge.loseResponseFor(readers[0])
      const before = site.edge.behavior.attempts.length
      const read = async (...issues) => {
        const start = Date.now()
        const result = await site.tool(compare, { revisions: issues.map(ids) }, access)
        expect(Date.parse(result.as_of)).toBeGreaterThanOrEqual(start)
        expect(Date.parse(result.as_of)).toBeLessThanOrEqual(Date.now())
        expect(result.note).toMatch(/first check times.*unknown/i)
        expect(result.note).toMatch(/outcomes.*approval.*attempt.*unknown/i)
        return result.revisions
      }
      expect((await site.send(commit(first))).result.structuredContent.scheduled).toBe(true)
      const initial = { frozen: 1, eligible_at_first_check: 1, attempts: 1, refusals: 0,
        accepted_recipients: Number(idless), delivered: 0, handoff_unknown: 1,
        accepted_unknown: Number(idless), unknown_without_acceptance: Number(!idless), unknown_outcomes: 1 }
      await expect.poll(async () => { await site.tick(); return read(first) }, { timeout: 20000 })
        .toMatchObject([{ total: initial }])
      const [send] = site.marketing()
      if (!idless) site.edge.restoreResponseFor(readers[0])
      const [snapshot] = await read(first)
      const { approved_at, total: { first_attempt_window } } = snapshot
      expect(first_attempt_window.earliest).toBe(first_attempt_window.latest)
      expect(Date.parse(approved_at)).toBeLessThanOrEqual(Date.parse(first_attempt_window.earliest))
      expect(Date.parse(first_attempt_window.latest)).toBeLessThanOrEqual(send.at)
      const second = prepared ?? await competing()
      if (idless) {
        expect(second).toMatchObject({ eligible_recipients: 0, audience: { excluded_count: 1 } })
        expect((await site.send(commit(second))).result.structuredContent.scheduled).toBe(false)
        expect(await read(first, second)).toMatchObject([{ total: initial }, null])
      } else {
        expect((await site.send(commit(second))).result.structuredContent).toMatchObject({ scheduled: true, recipients: 1 })
        const pair = () => read(first, second)
        const secondPass = { frozen: 1, eligible_at_first_check: 1, attempts: Number(!paced),
          accepted_recipients: Number(!paced), frequency_exclusions: 0, queued: Number(paced), handoff_unknown: 0 }
        await expect.poll(pair, { timeout: 20000 }).toMatchObject([{ total: initial }, { total: secondPass }])
        const [a, b] = await pair()
        expect(a).toEqual(snapshot)
        if (paced) {
          expect(b.total.first_attempt_window).toBeNull()
          expect(site.edge.behavior.attempts.length - before).toBe(1)
        } else {
          const attempts = site.edge.behavior.attempts.slice(before)
          expect(attempts).toHaveLength(2)
          expect(Date.parse(b.total.first_attempt_window.earliest)).toBeGreaterThanOrEqual(send.at)
          expect(Date.parse(b.total.first_attempt_window.latest)).toBeLessThanOrEqual(attempts[1].at)
          expect(attempts[1].at - attempts[0].at).toBeLessThan(86400000)
        }
        const delivered = { ...initial, unknown_outcomes: 0, first_attempt_window, delivered: 1, delivered_without_recorded_acceptance: 1,
          handoff_unknown: 0, unknown_without_acceptance: 0 }
        await site.notify(send, ['delivered'])
        expect(await pair()).toMatchObject([{ approved_at, total: delivered }, b])
        await site.notify(send, ['processed'])
        const settled = { ...delivered, accepted_recipients: 1, delivered_without_recorded_acceptance: 0 }
        const other = paced ? { total: { ...secondPass, frequency_exclusions: 1, skipped: 1,
          queued: 0, first_attempt_window: null } } : b
        await expect.poll(async () => { await site.tick(); return pair() }, { timeout: 20000 })
          .toMatchObject([{ approved_at, total: settled }, other])
      }
      expect(site.edge.behavior.attempts.length - before).toBe(paced || idless ? 1 : 2)
      await site.stop()
      expect(await site.status(compare, { revisions: [ids(first), ids(second)] }, access)).toBe(401)
    }, { emailRate: timing === 'during pacing' ? 5 : 120 }))
  }
})
