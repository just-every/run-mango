import { setTimeout as wait } from 'node:timers/promises'
import { expect, type Page } from '@playwright/test'
import { parseCsv } from '../../src/core/features/audience/csv'
import { providerEdge } from '../go-live/edge'
import { eventSigner } from '../go-live/sendgrid-events'
import { sender } from '../go-live/harness'
import { consentEvidence } from '../move-in/support'
import { openPage } from '../support/navigation'
import { agentInstallation } from './agent-installation.mjs'
import { commit, error, fresh, schedule, sendScope, sendTime } from './agent-newsletter'
import { ownerBrowser } from './welcome'

const place = 'Business > Settings > Domain, "Mail to customers and prospects"'

/** An agent asks the owner once for mail to customers, and nothing leaves before the owner turns it on. */
export async function ownerTurnsMailOn() {
  const edge = await providerEdge({ companyMail: true }), relay = edge.company!
  let site
  try {
    site = await agentInstallation(edge, eventSigner(), { provider: 'rer', handoffsPerMinute: 10 })
    await site.api('/api/settings/sender', 'PUT', sender)
    const confirmed = new Date(Date.now() - 30 * 86400000).toISOString()
    const { fingerprint } = await site.api('/api/audience/import-preview', 'POST', { consent: consentEvidence, files: [{ name: 'readers.csv', preset: 'csv-subscribed',
      csv: ['email,OPTIN_TIME,CONFIRM_TIME', ...['ann', 'cat'].map(name => `${name}@example.test,${confirmed},${confirmed}`)].join('\n') }] })
    let { job } = await site.api('/api/audience/imports', 'POST', { fingerprint })
    while (['queued', 'applying'].includes(job.state)) ({ job } = await site.api(`/api/audience/imports/${job.id}/resume`, 'POST', {}))

    // A flow for customers can be saved and turned on. The agent hears first that its messages would wait.
    const { id: reason_id } = await site.api('/api/settings/customer-reasons', 'POST', { words: 'They started a trial and our terms say we email about it.',
      covers: 'People who started a trial', shown: 'You get this because you started a trial.', kind: 'marketing', triggers: ['trial.started'],
      limits: { maxContacts: 50, dailyAttempts: 200, usdCentsPerAttempt: 1, allowClicks: false } })
    const flow = await site.tool('mango.flows.draft', { name: 'Trial', trigger: 'trial.started', goal_event: 'subscription.created', reason_id, send_within_hours: 48,
      messages: [{ subject: 'Your trial', preheader: 'A short note', html: '<p>It ends soon.</p>', delay_hours: 0 }], ...fresh() }, 'flows:write')
    const flowPreview = () => site.tool('mango.flows.preview', { revision_id: flow.revision_id, max_contacts: 20, tracking_enabled: false }, 'flows:read')
    const first = await flowPreview()
    expect(first).toMatchObject({ blockers: [], owner_request: { ask_now: true, where: place } })
    expect(first.advisories[0]).toMatch(/^Mail to people outside your company is off\..*ends unsent 48 hours after it fell due\.$/)

    // The next agent that meets the same switch does not ask again, and nothing leaves.
    const draft = await site.tool('mango.issues.draft', { subject: 'Winter harvest', preheader: 'At the market', body_html: '<p>Blood oranges this week.</p>',
      audience_id: 'newsletter', send_at: sendTime(Date.now() + 3600000), ...fresh() }, 'campaigns:write')
    expect(draft).toMatchObject({ ready_to_schedule: false, eligible_recipients: 2, owner_request: { ask_now: false, asked_at: first.owner_request.asked_at },
      blockers: [{ check: 'company-mail.outside' }] })
    const review = () => site.tool('mango.issues.review', { campaign_id: draft.campaign_id }, 'campaigns:read')
    const refused = await site.call(schedule, commit(await review()), sendScope)
    expect(refused.result?.structuredContent?.scheduled).not.toBe(true)
    await site.scheduled({ cron: '* * * * *' })
    expect(relay.requests).toEqual([])
    // The status names the same switch, so an agent hears of it before the first draft.
    expect((await site.tool('mango.setup.status', {}, 'setup:read')).mail).toMatchObject({ newsletters: 'confirmed_readers_only', missing: [{ needs: 'mail_to_customers', stops: ['newsletters'] }] })

    // The owner turns it on. Mango reads that within five minutes, and the request is gone from both answers.
    relay.outside = 'on'
    await (await site.database('DB')).prepare('UPDATE company_mail_state SET checked_at=0').run()
    const ready = await review()
    expect(ready).toMatchObject({ ready_to_schedule: true, blockers: [] })
    expect(ready.owner_request).toBeUndefined()
    // Run Edit Run vouches for the sender, so nobody is sent to renew a check that does not exist.
    const vouched = { in_force: true, ends_at: null, renew_url: null }
    expect(ready.sender_check).toMatchObject({ ...vouched, warning: null })
    expect((await site.tool('mango.setup.status', {}, 'setup:read')).mail.sender_check).toMatchObject(vouched)
    const later = await flowPreview()
    expect(later.owner_request).toBeUndefined()
    expect(later.advisories.join(' ')).not.toContain('outside your company')

    // The relay takes both copies, and its answer for one is lost. The issue stays open for that copy alone, and the report says so.
    relay.lose.set('ann@example.test', 1)
    const due = await site.tool('mango.issues.draft', { subject: 'Spring harvest', preheader: 'At the market', body_html: '<p>Peas this week.</p>',
      audience_id: 'newsletter', send_at: sendTime(), ...fresh() }, 'campaigns:write')
    const sent = await site.call(schedule, commit(await site.tool('mango.issues.review', { campaign_id: due.campaign_id }, 'campaigns:read')), sendScope)
    expect(sent.result.structuredContent).toMatchObject({ scheduled: true, recipients: 2 })
    const report = async () => (await site.tool('mango.newsletter.report', { campaign_id: due.campaign_id }, 'reports:read')).issues[0]
    // The company's limit is used up first, so both copies wait, prepared as an older Mango did: without the reader's one-click link.
    Object.assign(relay, { room: 0, retryAfter: 1 })
    await site.scheduled({ cron: '* * * * *' })
    const db = await site.database('DB'), prepared = 'revision_id=? AND lease_token IS NULL AND last_error_code=\'company-mail-limit\' AND outbound_request_json IS NOT NULL'
    await expect.poll(async () => (await db.prepare(`SELECT count(*) n FROM recipient_steps WHERE ${prepared}`).bind(due.revision_id).first()).n, { timeout: 60000 }).toBe(2)
    expect((await report()).still_open).toMatchObject({ copies_waiting: 2, copies_unknown: 0, rest_finished: false, look_again_at: expect.any(String) })
    await db.prepare(`UPDATE recipient_steps SET outbound_request_json=json_remove(outbound_request_json,'$.content.headers') WHERE ${prepared}`).bind(due.revision_id).run()
    relay.room = Infinity
    await expect.poll(async () => { await site.scheduled({ cron: '* * * * *' }); return (await report()).still_open }, { timeout: 90000, intervals: [2000] }).toMatchObject({ copies_waiting: 0, copies_leaving: 0, copies_unknown: 1,
      rest_finished: true, unknown_can_change: 'no', look_again_at: null, says: expect.stringMatching(/still dispatching.*no copies are queued or leaving.*never sends it again.*no later answer.*stop checking for that reply.*owner.*do not resend/i) })
    expect(await report()).toMatchObject({ state: 'dispatching', results: { accepted: 1, handoff_unknown: 1, failure_reasons: [], skip_reasons: [],
      cannot_say: [expect.stringMatching(/does not report what reached an inbox/), expect.stringMatching(/^Clicks were not counted/),
        expect.stringMatching(/never received an order.*do not mean that nobody bought/), expect.stringMatching(/^unsubscribes counts the link/)] } })
    expect(relay.requests.filter(request => request.status !== 429)).toHaveLength(2)
    const newsletterMail = { route: 'outside', body: { listUnsubscribe: expect.stringMatching(/^<https?:\/\/[^<>\s]+\/unsubscribe\/one-click\/[^<>\s]+>$/), listUnsubscribePost: true } }
    expect(relay.mail).toMatchObject([newsletterMail, newsletterMail])

    // Thirty more readers come in, and nobody at Run Edit Run was asked about them yet. At ten letters a minute two minutes are too short:
    // approval stops and names a send-by time, and only the agent's next save changes the owner's.
    const { fingerprint: more } = await site.api('/api/audience/import-preview', 'POST', { consent: consentEvidence, files: [{ name: 'more.csv', preset: 'csv-subscribed',
      csv: ['email,OPTIN_TIME,CONFIRM_TIME', ...Array.from({ length: 30 }, (_, n) => `reader${n}@example.test,${confirmed},${confirmed}`)].join('\n') }] })
    ;({ job } = await site.api('/api/audience/imports', 'POST', { fingerprint: more }))
    while (['queued', 'applying'].includes(job.state)) ({ job } = await site.api(`/api/audience/imports/${job.id}/resume`, 'POST', {}))
    const opens = Date.now() + 3600000, summer = { subject: 'Summer harvest', preheader: 'At the market', body_html: '<p>Plums this week.</p>', send_at: sendTime(opens) }
    const write = (args: object) => site.tool('mango.issues.draft', { ...summer, ...args, ...fresh() }, 'campaigns:write')
    const short = await write({ audience_id: 'newsletter', send_by: sendTime(opens + 120000) }), { sending_time } = short
    expect(short).toMatchObject({ ready_to_schedule: false, local_schedule: { send_by: sendTime(opens + 120000) }, blockers: [{ check: 'company-mail.pace', next_step: expect.stringContaining(sending_time.feasible_send_by) }] })
    expect(sending_time.confirmed_subscribers + sending_time.outside_people + sending_time.not_known_yet).toBe(short.eligible_recipients)
    const { campaign_id } = short, long = await write({ campaign_id, send_by: sending_time.feasible_send_by })
    expect(long).toMatchObject({ ready_to_schedule: true, blockers: [], local_schedule: { send_by: sending_time.feasible_send_by } })
    // The chosen time outlives a later edit that does not name it, and is never replaced in silence.
    expect(await write({ campaign_id, subject: 'Late summer harvest' })).toMatchObject({ local_schedule: { send_by: sending_time.feasible_send_by } })
    const late = await site.call('mango.issues.draft', { ...summer, campaign_id, send_at: sendTime(opens + 30 * 86400000), ...fresh() }, 'campaigns:write')
    expect(JSON.stringify(late)).toContain('has a send-by time of its own')
    expect(edge.unexpected).toHaveLength(0)
  } finally { try { await site?.close() } finally { await edge.close() } }
}

/** The minute job stands still while a letter leaves. Owner and agent hear in time who would miss it, and after the old
 * send-by time only copies with a new yes leave, once each. */
export async function standstillIsHeard(activity: Page) {
  const edge = await providerEdge({ companyMail: true }), relay = edge.company!, minute = 60000
  relay.outside = 'on'
  let site
  try {
    site = await agentInstallation(edge, eventSigner(), { provider: 'rer', handoffsPerMinute: 1, movableClock: true })
    await site.api('/api/settings/sender', 'PUT', sender)
    const confirmed = new Date(Date.now() - 30 * 86400000).toISOString()
    const readers = ['ann', 'bea', 'cat', 'dan', 'eve', 'fay', 'gus']
    const { fingerprint } = await site.api('/api/audience/import-preview', 'POST', { consent: consentEvidence, files: [{ name: 'readers.csv', preset: 'csv-subscribed',
      csv: ['email,OPTIN_TIME,CONFIRM_TIME', ...readers.map(name => `${name}@example.test,${confirmed},${confirmed}`)].join('\n') }] })
    let { job } = await site.api('/api/audience/imports', 'POST', { fingerprint })
    while (['queued', 'applying'].includes(job.state)) ({ job } = await site.api(`/api/audience/imports/${job.id}/resume`, 'POST', {}))

    const tick = () => site.scheduled({ cron: '* * * * *' })
    const got = (subject: string) => relay.mail.filter(mail => mail.body.subject === subject).map(mail => mail.to.split('@')[0]).sort()
    const notices = () => relay.mail.filter(mail => mail.messageKey.startsWith('send-by-notice:')).map(mail => mail.body.text as string)
    const report = async campaign_id => (await site.tool('mango.newsletter.report', { campaign_id }, 'reports:read')).issues[0]
    const page = campaign_id => site.api('/api/campaigns/' + campaign_id)
    const allow = (args, late, key = crypto.randomUUID()) => site.api(`/api/campaigns/${args.campaign_id}/reapprove`, 'POST',
      { revisionId: args.revision_id, idempotencyKey: key, laterSendBy: { stepId: late.stepId, at: late.later.at } })
    const letter = async (subject: string, minutes = 40) => {
      const draft = await site.tool('mango.issues.draft', { subject, preheader: 'At the market', body_html: '<p>Quinces this week.</p>',
        audience_id: 'newsletter', send_at: sendTime(site.now()), send_by: sendTime(site.now() + minutes * minute), ...fresh() }, 'campaigns:write')
      const args = commit(await site.tool('mango.issues.review', { campaign_id: draft.campaign_id }, 'campaigns:read'))
      const answer = await site.call(schedule, args, sendScope)
      if (answer.result.resultType === 'input_required') {
        const { id } = answer.result._meta['com.runeditrun/business-request'].arguments, { approval: { revision, summary_sha256, standing } } = await site.person('/agents/api/approvals/' + id)
        expect((await site.control(`/agents/api/approvals/${id}/approve`, { revision, summary_sha256, ...(standing ? { yes: 'standing' } : {}) })).approval.state).toBe('executed')
      }
      expect(await site.tool(schedule, args, sendScope)).toMatchObject({ scheduled: true })
      return args
    }
    // One copy leaves a minute, so each round is a minute later.
    const sendUntil = async (subject: string, copies: number) => {
      for (let round = 0; got(subject).length < copies; round++) {
        expect(round).toBeLessThan(20)
        const left = got(subject).length
        await tick()
        for (let look = 0; look < 20 && got(subject).length === left; look++) await wait(50)
        if (got(subject).length < copies) await site.advance(61000)
      }
    }
    // Nothing runs until this long before the time the letter has now.
    const standStill = async (campaign_id: string, before: number) => {
      site.queues.hold()
      const [step] = (await page(campaign_id)).steps
      await site.advance(Date.parse(step.dispatchUntil ?? step.sendByAt) - site.now() - before)
    }

    await tick()
    // The owner allows this letter and later ones. That is no yes to a letter that arrives later than it said.
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }], { silentOnSends: true })
    const first = await letter('Quinces')
    expect((await site.lastingYeses()).map(yes => [yes.surface, yes.in_force])).toEqual([['mango.newsletter', true]])
    expect((await report(first.campaign_id)).still_open.send_by_too_early).toBeUndefined()
    await sendUntil('Quinces', 1)
    expect(notices()).toEqual([])
    // Everybody could still be reached, but nobody knows when the job runs again. More time is offered now.
    await standStill(first.campaign_id, 20 * minute)
    const { late: [early] } = await page(first.campaign_id)
    expect(early).toMatchObject({ waiting: 6, wouldMiss: 0 })
    expect(Date.parse(early.later.at) - Date.parse(early.sendBy)).toBeGreaterThan(2 * 86400000)
    // Three and a half minutes are left, enough for four of the six who wait. Whoever looks hears it while nothing runs.
    await standStill(first.campaign_id, 3.5 * minute)
    const { still_open } = await report(first.campaign_id)
    expect(still_open.send_by_too_early).toMatchObject({ copies_waiting: 6, would_miss: 2, ask_for_more_time: { campaign_id: first.campaign_id, revision_id: first.revision_id } })
    expect(still_open.says).toMatch(/^2 of 6 waiting copies cannot leave before the send-by time .*may not start until it runs again\. Tell the owner now/)
    expect(Date.parse(still_open.minute_job_last_ran)).toBeLessThan(site.now() - 3 * minute)
    const { late: [missed] } = await page(first.campaign_id)
    expect(missed).toMatchObject({ waiting: 6, wouldMiss: 2, later: { at: still_open.send_by_too_early.feasible_send_by } })
    expect(await site.api('/api/campaigns')).toMatchObject({ late: [missed], scheduler: { state: 'overdue' } })
    // The relay takes the staff notice but its answer is lost. The next tick must not send it again.
    const { operator } = await site.api('/api/operator')
    relay.lose.set(operator.email, 1)
    await tick(); await tick()
    expect(notices()).toEqual([expect.stringMatching(/^Quinces: 2 of 6 waiting copies cannot leave[\s\S]*allow a later one[\s\S]*\/scheduled$/)])
    expect((await site.call(schedule, { ...still_open.send_by_too_early.ask_for_more_time, ...fresh() }, sendScope)).result.resultType).toBe('input_required')
    // Nobody says yes. Nothing leaves after the approved time, and a late yes revives nobody.
    await site.advance(5 * minute)
    site.queues.release()
    await tick(); await site.advance(2 * minute); await tick()
    await expect(allow(first, missed)).rejects.toThrow('HTTP 409')
    expect(error(await site.call(schedule, { ...still_open.send_by_too_early.ask_for_more_time, ...fresh() }, sendScope))).toBe('invalid_arguments')
    expect(got('Quinces')).toHaveLength(1)
    expect((await report(first.campaign_id)).results.expired_unsent).toBe(6)
    expect(notices()).toHaveLength(1)

    // Company policy now asks a person each time. The next letter stands still the same way, and one reader leaves the list meanwhile.
    await site.advance(2 * 86400000)
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    const second = await letter('Pears')
    await sendUntil('Pears', 1)
    await standStill(second.campaign_id, 3.5 * minute)
    const optOut = async (name: string) => {
      const { contacts: [contact] } = await site.api(`/api/contacts/search?address=${name}@example.test`)
      await site.api(`/api/contacts/${contact.id}/opt-out`, 'POST', { channel: 'email' })
    }
    const gone = readers.find(name => !got('Pears').includes(name))!
    await optOut(gone)
    const { copies_waiting, send_by_too_early: short } = (await report(second.campaign_id)).still_open
    expect(copies_waiting).toBe(6)
    expect(short).toMatchObject({ copies_waiting: 5, would_miss: 1 })
    // The agent asks for more time, and policy decides as it did for the letter. Until the yes, the approved time holds.
    const agreed = async () => (await page(second.campaign_id)).steps[0].dispatchUntil
    const before = await agreed()
    const asked = { ...short.ask_for_more_time, ...fresh() }, held = await site.call(schedule, asked, sendScope)
    expect(held.result.resultType).toBe('input_required')
    const id = held.result._meta['com.runeditrun/approval'].id
    const { approval } = await site.person('/agents/api/approvals/' + id)
    expect(approval.summary.items).toContainEqual(expect.stringContaining('5 of 7 copies'))
    expect(approval.classes.find(item => item.class === 'external').facts.measure).toBe(7)
    expect(await agreed()).toBe(before)
    expect((await site.decide(held)).body.approval.state).toBe('executed')
    expect(await site.tool(schedule, asked, sendScope)).toMatchObject({ more_time: true, copies: 5, send_by: short.feasible_send_by, decision: 'approval' })
    expect(await agreed()).toBe(short.feasible_send_by)
    expect((await report(second.campaign_id)).still_open.send_by_too_early).toBeUndefined()
    // The approved time passes and copies go on leaving. Then the job stands still again, and this time the owner allows more.
    site.queues.release()
    await site.advance(4 * minute)
    await sendUntil('Pears', 3)
    await standStill(second.campaign_id, minute)
    await tick()
    expect(notices()).toHaveLength(2)
    const { late: [again] } = await page(second.campaign_id), key = crypto.randomUUID()
    expect(again).toMatchObject({ waiting: 3, wouldMiss: 2 })
    const allowed = await allow(second, again, key)
    expect(allowed).toEqual({ status: 'later-send-by-allowed', copies: 3 })
    // A lost answer is asked for again and changes nothing.
    expect(await allow(second, again, key)).toEqual(allowed)
    site.queues.release()
    await site.advance(2 * minute)
    await sendUntil('Pears', 6)
    await tick()
    // Everybody else got exactly one copy.
    expect(got('Pears')).toEqual(readers.filter(name => name !== gone))
    const done = await report(second.campaign_id)
    expect(done).toMatchObject({ still_open: { copies_waiting: 0 }, results: { accepted: 6 } })
    expect(done.results.expired_unsent).toBeFalsy()
    // A returning agent can recover the first decision even after a later one and an empty queue.
    await site.reopen()
    const recovered = await site.call(schedule, asked, sendScope)
    expect(recovered.result._meta['com.runeditrun/receipt']).toMatchObject({ approval_id: id, decision_id: held.decision.id })
    expect(recovered.result.structuredContent).toMatchObject({ copies: 5, send_by: short.feasible_send_by })
    const { entries } = await site.api('/api/activity?action=later-send-by-allowed')
    expect(entries.map(entry => [entry.actorType, entry.detail.copies])).toEqual([['operator', 3], ['agent', 5]])

    // After restart the second notice has an acceptance receipt and the first still has no answer.
    const expected = [[second.revision_id, 'accepted'], [first.revision_id, 'uncertain']]
    const log = await site.api('/api/activity?action=send-by-notice')
    expect(log.entries.map(entry => [entry.objectId, entry.detail.state])).toEqual(expected)
    await ownerBrowser(activity, site)
    await openPage(activity, site.origin + '/app/settings/activity')
    const rows = activity.locator('tbody tr'), states = rows.locator('data:visible')
    await expect(states).toHaveCount(2)
    const descriptions = await states.allInnerTexts()
    expect(descriptions.every(text => text.trim().length > 0)).toBe(true)
    expect(new Set(descriptions).size).toBe(2)
    await activity.getByLabel('Action', { exact: true }).fill('send-by-notice')
    await activity.getByRole('button', { name: 'Apply filters' }).click()
    await expect(rows).toHaveCount(2)
    await expect(states.first()).toHaveAttribute('value', 'accepted')
    await expect(states.last()).toHaveAttribute('value', 'unknown')
    await expect(states).toHaveText(descriptions)
    expect((await rows.allInnerTexts()).some(text => text.includes(operator.email) || text.includes(operator.id))).toBe(false)
    const csv = await site.read(await activity.locator('a[download]').getAttribute('href'))
    expect(csv.status).toBe(200)
    expect(parseCsv(await csv.text()).map(row => [row.object, JSON.parse(row.detail).state])).toEqual(expected)
    await activity.close()
    expect(relay.calls.filter(call => call.body.messageKey?.startsWith('send-by-notice:')).length).toBe(2)

    // The mail service takes letters and its answers get lost. After the second in a row the others wait, so they still get theirs.
    await site.advance(2 * 86400000)
    for (const name of readers) relay.lose.set(`${name}@example.test`, 1)
    site.queues.hold()
    const third = await letter('Figs', 90)
    const attempts = () => relay.requests.filter(request => request.messageKey === `campaign:${third.campaign_id}`)
    const outages = () => relay.mail.filter(mail => mail.body.subject === 'Mango provider outage').map(mail => mail.body.text)
    // Neither the minute job nor the relay waits for the queue worker to finish.
    // Wait for it to release each lease before moving the clock past that lease.
    const db = await site.database('DB')
    const waitForRelease = (count: number, reason?: string) => {
      const released = db.prepare(`SELECT count(*) n FROM recipient_steps WHERE revision_id=?1
        AND lease_token IS NULL AND (?2 IS NULL OR last_error_code=?2)`).bind(third.revision_id, reason ?? null)
      return expect.poll(() => released.first('n')).toBe(count)
    }
    // Lose the replies between minute jobs so neither job can already have sent the notice.
    for (let lost = 1; lost <= 2; lost++) {
      if (lost > 1) await site.advance(61000)
      await tick()
      site.queues.release()
      await waitForRelease(lost, 'handoff-unknown')
      site.queues.hold()
    }
    expect(got('Figs')).toHaveLength(2)

    // The queue continues on its own. Hold the next subscription check at the relay
    // so the minute job writes the notice while this copy is still in flight.
    const { answer } = edge.relaySubscribers
    const checking = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
    edge.relaySubscribers.answer = async (...args) => {
      if (args[0] === 'status') { checking.resolve(); await resume.promise }
      return answer(...args)
    }
    try {
      await site.advance(61000)
      site.queues.release()
      await checking.promise
      expect(outages()).toHaveLength(0)
      await tick()
      expect(outages()).toHaveLength(1)
      expect(await report(third.campaign_id)).toMatchObject({
        still_open: { copies_waiting: 3, copies_leaving: 1, copies_unknown: 2 }, results: { handoff_unknown: 3, accepted: 0, delivered: 0 } })
      expect((await page(third.campaign_id)).results.steps[0]).toMatchObject({ inFlightCount: 1, unclearCount: 2 })
    } finally {
      edge.relaySubscribers.answer = answer
      resume.resolve()
    }

    for (let round = 1; round <= 3; round++) {
      if (round > 1) { await site.advance(61000); await tick() }
      await waitForRelease(round, 'company-mail-relay')
      expect(attempts().map(request => request.status)).toEqual(['lost', 'lost'])
      const issue = await report(third.campaign_id)
      expect(issue).toMatchObject({
        still_open: { copies_waiting: 4, copies_leaving: 0, copies_unknown: 2, unknown_can_change: 'no' },
        results: { handoff_unknown: 2, accepted: 0, delivered: 0 } })
      expect(Date.parse(issue.still_open.look_again_at)).toBeGreaterThan(site.now())
      expect(issue.still_open.says).toContain('Do not count uncertainty as delivery or refusal. Do not resend.')
    }
    expect(outages()).toEqual([expect.stringContaining('2 copies have no clear answer. Each may have arrived and is never sent again.')])
    // Then it does not answer at all. Mango stops until it does again. The owner has heard it that day.
    const answers = relay.handle
    relay.lose.clear()
    let whileDown = 0
    relay.handle = async (_path, body, _request, response) => {
      if (body.subject === 'Figs') whileDown++
      response.destroy()
    }
    try {
      await site.advance(16 * minute)
      await tick()
      expect((await report(third.campaign_id)).still_open.waiting_on).toContainEqual(expect.objectContaining({ code: 'provider-outage' }))
    } finally { relay.handle = answers }
    expect(whileDown).toBe(0)
    await site.advance(16 * minute)
    expect(attempts().map(request => request.status)).toEqual(['lost', 'lost'])
    await tick()
    await sendUntil('Figs', 6)
    await waitForRelease(6)
    await tick()
    expect(outages()).toHaveLength(1)
    expect(got('Figs')).toEqual(readers.filter(name => name !== gone))
    // The relay can deduplicate mail, so check every request as well as the copies it kept.
    expect(attempts().map(request => request.to.split('@')[0]).sort()).toEqual(got('Figs'))
    expect(await report(third.campaign_id)).toMatchObject({
      still_open: { copies_waiting: 0, copies_leaving: 0, copies_unknown: 2, rest_finished: true, unknown_can_change: 'no', look_again_at: null },
      results: { handoff_unknown: 2, accepted: 4, delivered: 0 } })

    // This time that wait outlasts the letter. Whoever waits is not given up before the time has come, so the owner can still give more.
    const heldByRelay = async (subject: string) => {
      await site.advance(2 * 86400000)
      for (const name of readers) relay.lose.set(`${name}@example.test`, 1)
      const issue = await letter(subject)
      await sendUntil(subject, 1)
      await standStill(issue.campaign_id, 4.5 * minute)
      site.queues.release()
      await sendUntil(subject, 2)
      relay.lose.clear()
      for (let round = 0; round < 3; round++) { await site.advance(61000); await tick(); await wait(1000) }
      return issue
    }
    const fourth = await heldByRelay('Plums')
    const { late: [held4] } = await page(fourth.campaign_id)
    expect(held4).toMatchObject({ waiting: 4, wouldMiss: 4 })
    expect((await allow(fourth, held4)).status).toBe('later-send-by-allowed')
    await site.advance(6 * minute)
    await sendUntil('Plums', 6)
    await tick()
    expect(got('Plums')).toEqual(readers.filter(name => name !== gone))
    expect((await report(fourth.campaign_id)).results.expired_unsent).toBeFalsy()

    // Two unclear copies, one erasure and one withdrawal while the owner considers the request.
    const [outside, ...list] = readers.filter(name => name !== gone)
    await optOut(outside!)
    const fifth = await heldByRelay('Grapes'), { campaign_id } = fifth
    const [erased, leaving, last] = list.filter(name => !got('Grapes').includes(name))
    const { contacts: [contact] } = await site.api(`/api/contacts/search?address=${erased}@example.test`)
    let { receipt } = await site.api('/api/contacts/' + contact.id, 'DELETE')
    while (receipt.state === 'pending') receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    const request = { ...(await report(campaign_id)).still_open.send_by_too_early.ask_for_more_time, ...fresh() }
    const pending = await site.call(schedule, request, sendScope)
    expect(pending.result.resultType).toBe('input_required')
    await optOut(leaving!)
    expect((await page(campaign_id)).late).toMatchObject([{ waiting: 1, wouldMiss: 1 }])
    expect(await report(campaign_id)).toMatchObject({ still_open: { copies_waiting: 2, send_by_too_early: { copies_waiting: 1 } },
      results: { skipped: 1, handoff_unknown: 2, accepted: 0, delivered: 0 } })
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    expect(await site.tool(schedule, request, sendScope)).toMatchObject({ more_time: true, copies: 1 })

    // When the last reader leaves, even a previously offered time helps nobody.
    await standStill(campaign_id, minute)
    const { late: [offer] } = await page(campaign_id)
    const proposed = (await report(campaign_id)).still_open.send_by_too_early.ask_for_more_time
    await optOut(last!)
    expect((await page(campaign_id)).late).toEqual([])
    await expect(allow(fifth, offer)).rejects.toThrow('HTTP 409')
    expect(error(await site.call(schedule, { ...proposed, ...fresh() }, sendScope))).toBe('invalid_arguments')
    expect((await page(campaign_id)).steps[0].dispatchUntil).toBe(request.send_by)
    site.queues.release()
    await site.advance(2 * minute); await tick()
    expect(got('Grapes')).toHaveLength(2)
    expect(edge.unexpected).toHaveLength(0)
  } finally { try { await site?.close() } finally { await edge.close() } }
}

/** The owner joins two confirmed records during review. Keep both positions in the
 * approval, but only the surviving reader can get a later deadline and one handoff. */
export async function delayedJoin() {
  const edge = await providerEdge({ companyMail: true }), relay = edge.company!, minute = 60000
  const at = (name: string) => name + '@example.test'
  let site
  try {
    site = await agentInstallation(edge, eventSigner(), { provider: 'rer', movableClock: true })
    await site.api('/api/settings/sender', 'PUT', sender)
    const tick = () => site.scheduled({ cron: '* * * * *' })
    for (const name of ['old', 'new', 'stay', 'unknown', 'left']) {
      const { disclosure } = await site.api('/subscribe/info')
      const { receipt } = await site.api('/subscribe/info', 'POST', { embedded: false, medium: 'social' })
      await site.api('/subscribe', 'POST', { email: at(name), consent: true, disclosure, formReceipt: receipt, 'cf-turnstile-response': 'good-' + name })
      expect(edge.relaySubscribers.mailed.includes(at(name))).toBe(true)
      edge.relaySubscribers.states.set('newsletter:' + at(name), 'confirmed')
    }
    await tick()
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }, { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    site.queues.hold()
    const { campaign_id, revision_id } = await site.tool('mango.issues.draft', { subject: 'Grapefruit', preheader: 'At the market', body_html: '<p>Pink and red.</p>',
      audience_id: 'newsletter', send_at: sendTime(site.now() + minute * 2), send_by: sendTime(site.now() + 40 * minute), ...fresh() }, 'campaigns:write')
    const args = commit(await site.tool('mango.issues.review', { campaign_id }, 'campaigns:read'))
    expect((await site.decide(await site.call(schedule, args, sendScope))).body.approval.state).toBe('executed')
    const report = async () => (await site.tool('mango.newsletter.report', { campaign_id }, 'reports:read')).issues[0]
    await site.advance(25 * minute)
    const request = { ...(await report()).still_open.send_by_too_early.ask_for_more_time, ...fresh() }
    const pending = await site.call(schedule, request, sendScope)
    expect(pending.result.resultType).toBe('input_required')
    const move = await site.tool('mango.subscribers.move_address', { old_email: at('old'), new_email: at('new'), written_from: at('old'),
      how: 'email', words: 'I have a new address.', ...fresh() }, 'subscribers:read subscribers:write')
    expect(move.status).toBe('waiting_for_owner')
    const { addressChange } = await site.api('/api/contacts/' + move.contact_url.split('/').at(-1))
    expect((await site.api('/api/contacts/address-changes/' + addressChange.id, 'POST', { allow: true })).outcome).toBe('moved')
    await site.tool('mango.subscribers.unsubscribe', { email: at('left'), reason: 'email', ...fresh() }, 'preferences:write')
    expect((await report()).still_open).toMatchObject({ copies_waiting: 5, send_by_too_early: { copies_waiting: 3 } })
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    const receipt = await site.tool(schedule, request, sendScope)
    expect(receipt.copies).toBe(3)
    await site.advance(17 * minute)
    relay.lose.set(at('unknown'), 1)
    await site.reopen()
    site.queues.release()
    await expect.poll(async () => { await tick(); return (await report()).still_open.rest_finished }, { timeout: 45000 }).toBe(true)
    await site.reopen()
    await tick()
    const { results } = await report()
    expect(results).toMatchObject({ accepted: 2, skipped: 2, handoff_unknown: 1, skip_reasons: [{ code: 'reader_left_out', count: 2 }] })
    expect(results.expired_unsent).toBeFalsy()
    const { rows } = await site.api(`/api/campaigns/${campaign_id}/recipients?revisionId=${revision_id}`)
    expect(rows.filter(row => row.reason === 'contact-merged')).toMatchObject([{ destination: null, sendByAt: null }])
    expect(relay.mail.filter(mail => mail.body.subject === 'Grapefruit').map(mail => mail.to).sort()).toEqual(['new', 'stay', 'unknown'].map(at))
    expect(await site.tool(schedule, request, sendScope)).toEqual(receipt)
    expect(edge.unexpected).toHaveLength(0)
  } finally { try { await site?.close() } finally { await edge.close() } }
}
