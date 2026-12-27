import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { activityDetail, activityWords } from '../../src/core/features/auth/ui/activity-wording'
import { readableDetail } from '../../src/core/features/campaigns/approval-finding-words'
import { sender } from '../go-live/harness'
import { commit, error, fresh, newsletter, schedule, sendScope, sendTime, independentSteps } from './agent-newsletter'
import { answerReaders } from './agent-readers'
import { companyStops } from './company-stops'
import { letterProducts } from './letter-products'
import { followDepartures } from './reader-departures'
import { sameForEveryAddress } from './same-for-every-address'
import { followMovedReaders } from './waiting-moves'
import { delayedMoves } from './delayed-moves'
import { delayedJoin } from './agent-company-mail'

const scheduledInActivity = async (site: any) => {
  const { entries: [entry] } = await site.api('/api/activity?action=approved')
  return [activityWords(entry.action, entry.actorType), activityDetail(entry.detail)]
}
const automatic = { id: 'all', class: '*', do: 'autonomous' }
const approval = { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }

test('[SURFACE-005][SEND-001] a scoped agent commits the reviewed issue and follows actual email outcomes after restart', async () => {
  const readers = ['one@example.test', 'two@example.test', 'leave@example.test', 'cleaned@example.test', 'fail@example.test']
  await newsletter(readers, async site => {
    const { signup_cohorts } = await site.tool('mango.newsletter.report', {}, 'reports:read')
    const audience_id = signup_cohorts.rows.find(row => row.source === 'Social').audience_id
    await site.signup('outside@example.test')
    // These copies need time to leave even when the journey starts just before midnight.
    const oneHourWindow = (at: number) => ({ send_at: sendTime(at), send_by: sendTime(at + 3600000) })
    const due = Math.ceil((site.now() + 12000) / 60000) * 60000
    const saved = await site.draft({ audience_id, ...oneHourWindow(due) })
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
    expect(native.attribution.scheduledBy).toMatchObject({ agentName: native.attribution.preparedBy.agentName, approvedBy: null })
    expect(await scheduledInActivity(site)).toEqual(['Scheduled a campaign', 'Allowed by company policy'])
    // The third reader asks by mail to stop. The agent takes them off the scheduled issue.
    const unsubscribe = 'mango.subscribers.unsubscribe'
    const leaving = { email: ' Leave@Example.test ', reason: 'email' }
    const { contacts: [leaver] } = await site.api('/api/contacts/search?address=' + encodeURIComponent(readers[2]))
    const reader = () => site.api('/api/contacts/' + leaver.id)
    const eligible = async () => (await site.tool('mango.audiences.list', { audience_id }, 'campaigns:read')).preview.eligible_count
    expect(await eligible()).toBe(5)
    expect(await site.status(unsubscribe, { ...leaving, ...fresh() }, 'preferences:read campaigns:write segments:write')).toBe(403)
    const answered = await site.tool(unsubscribe, { ...leaving, ...fresh() }, 'preferences:write')
    expect(answered).toMatchObject({ status: 'opted_out', channel: 'email' })
    expect(await eligible()).toBe(4)
    const recorded = await reader()
    expect(recorded.contact.emailStatus).toBe('unsubscribed')
    expect(recorded.history.filter(item => item.kind === 'opt-out')).toMatchObject([{ detail: 'The reader asked by email. Recorded by an agent.' }])
    // Repeating it, or naming a stranger, gives the same answer and changes no record.
    expect(await site.tool(unsubscribe, { email: readers[2], reason: 'phone', ...fresh() }, 'preferences:write')).toEqual(answered)
    expect(await site.tool(unsubscribe, { email: 'stranger@example.test', reason: 'support', ...fresh() }, 'preferences:write')).toEqual(answered)
    // No input leads back onto the list. The door refuses fields the tool does not have.
    expect(error(await site.call(unsubscribe, { ...leaving, status: 'subscribed', channel: 'sms', ...fresh() }, 'preferences:write'))).toBe('undeclared_arguments')
    expect(await reader()).toEqual(recorded)
    for (const extra of [{ reason: 'resubscribe' }, { email: 'not an address' }])
      expect(error(await site.call(unsubscribe, { ...leaving, ...extra, ...fresh() }, 'preferences:write'))).toBe('invalid_arguments')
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

    // The owner asks about one period, not the last 30 days. Earlier time was never recorded.
    const period = async (from: number, to: number) => (await site.tool('mango.newsletter.report',
      { from: new Date(from).toISOString(), to: new Date(to).toISOString() }, 'reports:read')).list.window
    const now = Date.now(), current = await period(now - 1, now + 60000)
    expect(current).toMatchObject({ status: 'partial', net: 0, changes: [] })
    expect(current.subscribed_at_end).toBe(4)
    const [joined, left] = ['subscription', 'unsubscribe'].map(kind => async () =>
      (await period(now - 3600000, now + 60000)).changes.find(change => change.kind === kind)?.count)
    expect([await joined(), await left()]).toEqual([6, 1])
    expect(await period(0, 86400000)).toMatchObject({ status: 'unavailable', net: null, changes: null, subscribed_at_start: null })

    const db = await site.database('DB')
    const again = { id: "id||'-'||n", contact_id: "contact_id||'-'||n", email: "n||'-'||email", destination: "n||'-'||destination" }
    const copy = async (first: number, last: number) => { for (const table of ['contacts', 'contact_email_addresses', 'consent_evidence']) {
      const from = `FROM ${table} WHERE ${table === 'contacts' ? 'id' : 'contact_id'}=(SELECT id FROM contacts WHERE email='outside@example.test')`
      const columns = Object.keys(await db.prepare('SELECT * ' + from).first())
      await db.prepare(`INSERT INTO ${table}(${columns}) WITH RECURSIVE copies(n) AS (SELECT ${first} UNION ALL SELECT n+1 FROM copies WHERE n<${last})
        SELECT ${columns.map(name => again[name] ?? name)} ${from.replace(' WHERE', ' CROSS JOIN copies WHERE')}`).run()
    } }
    // One Worker run has room for a few messages. The next runs send the rest, once each.
    await copy(1000, 1019)
    const several = await site.draft({ audience_id: 'newsletter', ...oneHourWindow(site.now()) }), sentBefore = site.marketing().length
    expect((await site.send(commit(several))).result.structuredContent).toMatchObject({ scheduled: true, recipients: 22 })
    await site.tick()
    await expect.poll(async () => (await site.report(several.campaign_id)).results, { timeout: 40000 }).toMatchObject({ accepted: 22, queued: 0, held: 0 })
    const once = site.marketing().slice(sentBefore).map(row => row.to)
    expect([once.length, new Set(once).size]).toEqual([22, 22])

    // A 120/minute limit plus one second per response gives 40 copies
    // per minute. 620 need 16 whole minutes. The default cutoff leaves 15.
    await copy(1, 620)
    const tomorrow = site.now() + 86400000
    const date = sendTime(tomorrow).slice(0, 10), send_at = date + 'T23:44'
    const large = await site.draft({ audience_id: 'newsletter', send_at })
    const short = await site.review(large.campaign_id)
    expect(short).toMatchObject({ eligible_recipients: 620, ready_to_schedule: false,
      local_schedule: { time_zone: 'Australia/Brisbane', send_at, send_by: date + 'T23:59' },
      sending_time: { takes_about: '16 minutes' }, blockers: [{ check: 'schedule.pace' }] })
    expect((await site.report(large.campaign_id)).state).toBe('draft')
    const send_by = sendTime(tomorrow + 86400000).slice(0, 10) + 'T00:00'
    await site.draft({ campaign_id: large.campaign_id, audience_id: 'newsletter', send_at, send_by })
    const checked = await site.review(large.campaign_id)
    expect(checked.blockers).toEqual([])
    expect(checked).toMatchObject({ eligible_recipients: 620, ready_to_schedule: true, local_schedule: { send_at, send_by } })
    expect((await site.send(commit(checked))).result.structuredContent).toMatchObject({ scheduled: true, recipients: checked.eligible_recipients })
    expect((await site.report(large.campaign_id)).results).toMatchObject({ queued: 620, accepted: 0 })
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

    // Policy lets it run but says nothing about customer sends, so the first issue waits. The owner reads it on their Today.
    await site.policy([automatic], { silentOnSends: true })
    const business = 'com.runeditrun/business-request'
    const issues = []
    const lineup = async (subject: string) => {
      issues.push(await site.draft({ subject, send_at: sendTime(Date.now() + 86400000) }))
      return site.send(commit(issues.at(-1)))
    }
    const first = await lineup('Spring orchard'), reference = first.result._meta[business]
    expect(first.result.resultType).toBe('input_required')
    expect(reference.tool).toBe('native_approval.reference')
    expect(JSON.stringify(reference)).not.toMatch(/Spring orchard|Blood oranges|@/)
    expect(await site.today(reference.arguments)).toMatchObject({ state: 'pending', standing: true, ask: {
      title: 'Approve and schedule a reviewed newsletter issue', subject: 'Newsletter email', to: ['1 reader of your newsletter'],
      text: expect.stringContaining('Blood oranges this week.'), lines: expect.arrayContaining(['Subject: Spring orchard']),
      allows: 'Agents may schedule newsletter issues to your subscribers without asking you about each one.' } })
    // Nobody decides on a merge field: the address and the links are in words.
    expect((await site.today(reference.arguments)).ask.text).toMatch(/Unsubscribe \(each reader’s own link\)/)
    expect((await site.today(reference.arguments)).ask.text).not.toContain('{{')
    expect((await site.decide(first, 'reject')).body.approval.state).toBe('rejected')
    expect((await site.today(reference.arguments)).state).toBe('rejected')
    // A block for one screen only, words on hover and marks that turn text around are all named to the person who decides.
    const partly = await site.draft({ subject: '\u202BLadders\u202C', send_at: sendTime(Date.now() + 86400000) })
    await site.api('/api/campaign-revisions/' + partly.revision_id, 'PATCH', { emailMobile: [{ block: 1, hideOnMobile: true }, { block: 2, hideOnDesktop: true }],
      emailBody: '<p title="Only this week">Blood\u200F oranges.</p><p>Bring a ladder, {{displayName | fallback: friend}}.</p><p>Tap to call.</p>' })
    const named = await site.send(commit(await site.review(partly.campaign_id))), { ask } = await site.today(named.result._meta[business].arguments)
    expect(ask).toMatchObject({ text: expect.stringContaining('Blood[direction mark U+200F] oranges.'),
      lines: expect.arrayContaining(['Subject: [direction mark U+202B]Ladders[direction mark U+202C]', 'Shown on hover: “Only this week”',
        'Not on every screen: “Bring a ladder, [name, or “friend”].” (only on computers) , “Tap to call.” (only on phones)']) })
    expect((await site.decide(named, 'reject')).body.approval.state).toBe('rejected')
    const next = await lineup('Summer orchard'), { id } = next.result._meta[business].arguments
    const { approval: { revision, summary_sha256 } } = await site.person('/agents/api/approvals/' + id)
    expect((await site.control(`/agents/api/approvals/${id}/approve`, { revision, summary_sha256, yes: 'standing' })).approval.state).toBe('executed')
    const [yes, ...others] = await site.lastingYeses()
    expect([yes.surface, yes.in_force, others]).toEqual(['mango.newsletter', true, []])
    const unasked = (await lineup('Autumn orchard')).result
    expect(unasked.structuredContent).toMatchObject({ scheduled: true })
    expect(unasked._meta['com.runeditrun/receipt'].yes).toBe('standing')
    await site.control(`/agents/api/standing/${yes.id}/take-back`)
    expect((await lineup('Early orchard')).result.resultType).toBe('input_required')
    // The review said beforehand what each request then did.
    expect(issues.map(issue => [issue.authority.disposition, issue.authority.requires_approval, issue.authority.first_yes]))
      .toEqual([['approval', true, true], ['approval', true, true], ['autonomous', false, false], ['approval', true, true]])
    for (const { campaign_id, revision_id } of issues.slice(1, 3))
      expect(await site.tool('mango.issues.cancel', { campaign_id, revision_id, ...fresh() }, 'campaigns:cancel')).toMatchObject({ cancelled: true })
    await site.policy([automatic, approval])
    await site.api('/api/insights/open-tracking', 'PUT', { enabled: true })
    expect(error(await site.send(commit(initial)))).toBe('approval_evidence_changed')
    const updated = await site.review(campaign_id)
    expect(updated.open_tracking_enabled).toBe(true)
    const edited = await site.draft({ campaign_id, subject: 'Changed after review' })
    // The log names the agent that saved the draft, not the owner it works for.
    expect((await site.api('/api/activity?action=draft.saved')).entries[0]).toMatchObject({ actorType: 'agent', objectId: edited.revision_id, detail: { campaignId: campaign_id, agent: expect.any(String) } })
    expect(error(await site.send(commit(updated)))).toBe('approval_evidence_changed')
    const held = await site.send(commit(edited))
    expect(held.result.resultType).toBe('input_required')
    expect(held.decision.disposition).toBe('approval')
    expect((await site.owner(campaign_id)).campaign.state).toBe('draft')
    expect((await site.decide(held, 'reject')).body.approval.state).toBe('rejected')
    const stale = await site.send(commit(edited))
    const approvalPage = async () => (await site.read('/agents/approvals/' + stale.result._meta['com.runeditrun/approval'].id)).text()
    const signing = await approvalPage()
    expect(signing).toContain('Subject: Changed after review')
    expect(signing).toMatch(/Send at \d{4}-\d\d-\d\d \d\d:\d\d and no later than \d{4}-\d\d-\d\d \d\d:\d\d, Australia\/Brisbane time/)
    expect(signing).not.toContain('Nothing was sent')
    await site.optOut('first@example.test')
    await site.signup('second@example.test')
    const current = await site.review(campaign_id)
    expect(current.eligible_recipients).toBe(edited.eligible_recipients)
    expect(current.review_digest).not.toBe(edited.review_digest)
    expect((await site.decide(stale)).body.approval).toMatchObject({ state: 'refused', code: 'approval_evidence_changed' })
    expect(await approvalPage()).toContain('Nothing was sent, scheduled or published by it.')
    expect((await site.report(campaign_id)).results).toBeUndefined()
    const args = commit(current)
    const pending = await site.send(args)
    expect(pending.result.resultType).toBe('input_required')
    expect(site.marketing()).toHaveLength(0)
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    const approved = await site.send(args)
    expect(approved.result.structuredContent).toMatchObject({ scheduled: true, operation_id: pending.decision.id })
    expect(approved.result._meta['com.runeditrun/receipt'].approved_by).toHaveLength(1)
    // The owner finds their own yes on the letter's page and in the activity log.
    const { scheduledBy } = (await site.owner(campaign_id)).attribution
    expect(scheduledBy.approvedBy).toBe(scheduledBy.forName)
    expect(await scheduledInActivity(site)).toEqual(['Scheduled a campaign', `Approved by ${scheduledBy.forName}`])
    // Who was left out stands among the checks in words.
    const leftOut = (await site.owner(campaign_id)).checks.find(item => item.kind === 'audience.exclusions')
    expect(readableDetail(leftOut.detail)).toBe('No matching contact was left out.')
    expect(readableDetail('{"email-pending":2,"dormant":1}')).toBe('Left out: Email Pending 2, Dormant 1.')
    await site.tick()
    await expect.poll(async () => (await site.report(campaign_id)).results.accepted, { timeout: 30000 }).toBe(1)
    expect(site.marketing().map(row => row.to)).toEqual(['second@example.test'])

    // The person answers 29 days later. Two yeses and the agent's retries still send it once.
    // An issue's yes is bound to its exact readers, so use one whose frequency window will not reopen meanwhile.
    await site.optOut('second@example.test')
    await site.signup('third@example.test')
    await site.policy([automatic, { ...approval, wait: 'P30D' }])
    const due = Math.ceil((Date.now() + 29.25 * 86400000) / 60000) * 60000
    const month = await site.draft({ send_at: sendTime(due) })
    const review = await site.review(month.campaign_id)
    expect(review.eligible_recipients).toBe(1)
    const later = commit(review)
    const waiting = await site.send(later)
    expect(waiting.result.resultType).toBe('input_required')
    await site.advance(29 * 86400000)
    const request = 'com.runeditrun/approval'
    expect((await site.send(later)).result._meta[request].id).toBe(waiting.result._meta[request].id)
    for (let yes = 0; yes < 2; yes++) expect((await site.decide(waiting)).body.approval.state).toBe('executed')
    const scheduled = (await site.send(later)).result
    expect(scheduled.structuredContent).toMatchObject({ scheduled: true, recipients: 1 })
    expect((await site.send(later)).result._meta['com.runeditrun/receipt']).toEqual(scheduled._meta['com.runeditrun/receipt'])
    expect(site.marketing()).toHaveLength(1)
    await site.advance(Math.ceil(0.25 * 86400000) + 120000)
    await site.tick()
    await expect.poll(async () => (await site.report(month.campaign_id)).results.accepted, { timeout: 30000 }).toBe(1)
    await site.tick()
    expect(site.marketing()).toHaveLength(2)

    // Where only the company's rule on inactive readers holds everybody back, the advice names that rule and who can change it.
    const rule = (enabled: boolean) => site.api('/api/settings/audience-exclusions', 'PUT', { policy: { enabled, windowDays: enabled ? 20 : 365 } })
    await rule(true)
    const inactive = await site.draft()
    expect(inactive).toMatchObject({ ready_to_approve: false, audience_exclusions: expect.arrayContaining([{ reason: 'dormant', count: 1 }]) })
    expect(inactive.blockers.find(item => item.check === 'audience.eligible').next_step).toContain('switch off “Exclude dormant contacts by default” in Settings → Audience inactivity default')
    await rule(false)

    // The owner's sender check ends before the next issue goes out. The agent and the person are told in time.
    await site.optOut('third@example.test')
    await site.signup('fourth@example.test')
    const senderCheck = async () => (await site.tool('mango.setup.status', {}, 'setup:read')).mail.sender_check
    const { in_force, ends_at, local_ends_at, time_zone, renew_url, says } = await senderCheck()
    expect(in_force).toBe(true)
    expect(says).toContain(`${ends_at} (${local_ends_at} ${time_zone})`)
    const beyond = await site.draft({ send_at: sendTime(Date.now() + 30.75 * 86400000) })
    expect(beyond).toMatchObject({ ready_to_schedule: true, sender_check: { ends_at, warning: expect.stringContaining('will not be sent unless an owner renews') } })
    const past = commit(beyond), unanswered = await site.send(past)
    expect(unanswered.result.inputRequests.approval.params.message).toContain(`ends at ${ends_at}. If the yes comes after that, nothing is scheduled`)
    const shown = await site.person('/agents/api/approvals/' + unanswered.result._meta[request].id)
    expect(shown.approval.summary.items).toContainEqual(expect.stringMatching(/^Sender check: .* a yes starts nothing/))
    await site.advance(86400000)
    expect((await site.decide(unanswered)).body.approval.state).toBe('executed')
    const missed = (await site.send(past)).result.structuredContent
    expect(missed).toMatchObject({ scheduled: false, sender_check: { in_force: false, ends_at } })
    expect(missed.next).toMatch(/^Nothing was scheduled or sent.*The approval came after that\. Ask an owner/)
    expect(missed.next).toContain(renew_url)

    // A renewal between the request and the yes keeps that yes good.
    const asked = commit(await site.review(beyond.campaign_id)), second = await site.send(asked)
    // The owner's Today says the same as the yes would, before and after it.
    const today = async (request: Awaited<ReturnType<typeof site.send>>) => (await site.today(request.result._meta[business].arguments)).state
    expect(await today(second)).toBe('pending')
    await site.checkSender()
    expect((await senderCheck()).in_force).toBe(true)
    const renewed = await today(second)
    expect((await site.decide(second)).body.approval.state).toBe('executed')
    expect((await site.send(asked)).result.structuredContent).toMatchObject({ scheduled: true, sender_check: { in_force: true, warning: null } })

    // So does a new newsletter time zone. The letter keeps the moment that was shown.
    const moved = await site.draft({ send_at: sendTime(site.now() + 86400000) }), zoned = commit(moved), third = await site.send(zoned)
    expect(await today(third)).toBe('pending')
    await site.api('/api/settings/newsletter-time-zone', 'PUT', { timeZone: 'Europe/Dublin' })
    const rezoned = await today(third), answer = (await site.decide(third)).body.approval
    expect({ renewed, rezoned, yes: answer.state }).toEqual({ renewed: 'pending', rezoned: 'pending', yes: 'executed' })
    expect((await site.send(zoned)).result.structuredContent).toMatchObject({ scheduled: true, scheduled_at: moved.scheduled_at })
    // Repeating the card's words never lets a changed letter through.
    const replaced = await site.draft({ send_at: sendTime(site.now() + 86400000) }), fourth = await site.send(commit(replaced))
    await site.draft({ campaign_id: replaced.campaign_id, subject: 'Changed while it waited' })
    expect((await site.decide(fourth)).body.approval).toMatchObject({ state: 'refused', code: 'approval_evidence_changed' })

    // Delivery takes only the sender in Settings. A draft from before a change takes the new one when it is saved again.
    await site.api('/api/settings/sender', 'PUT', { ...sender, displayName: 'Mango Orchard' })
    await site.draft({ campaign_id: implicit.campaign_id })
    expect((await site.api('/api/campaigns/' + implicit.campaign_id + '/review')).revision.senderName).toBe('Mango Orchard')
  }, { movableClock: true })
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
    const requests = [first, second].map(commit)
    const calls = await Promise.all(requests.map(site.send))
    const winner = calls.findIndex(answer => answer.result?.structuredContent?.scheduled)
    expect(winner).toBeGreaterThanOrEqual(0)
    expect(error(calls[1 - winner])).toBe('policy_blocked')
    const collection = await site.send(requests[winner])
    // Collecting the completed operation discounts only its own proved charge.
    const original = calls[winner].result
    expect(collection.result.structuredContent).toEqual(original.structuredContent)
    const reviewMeta = 'com.runeditrun/review'
    const review = original._meta[reviewMeta]
    expect(review.id).toBeTruthy()
    expect(collection.result._meta[reviewMeta]).toEqual(review)
    const refused = await site.send({ ...requests[1 - winner], ...fresh() })
    expect(error(refused)).toBe('policy_blocked')
    const guidance = answer => JSON.parse(answer.result.content[0].text)
    expect(guidance(refused)).toEqual(guidance(calls[1 - winner]))
    expect(guidance(refused).next).toContain('mango.newsletter.report')
    expect((await site.report([first, second][1 - winner].campaign_id)).state).toBe('draft')
    const db = await site.database('DB')
    expect(await db.prepare(`SELECT count(*) charges, sum(json_extract(item.value,'$.facts.measure')) recipients
      FROM agent_door_usage u, json_each(u.classes) item WHERE json_extract(item.value,'$.class')='external'`).first())
      .toEqual({ charges: 1, recipients: 1 })
    const { campaign_id } = [first, second][winner]
    expect((await site.person('/agents/api/audit')).differs_from_policy).toBe(0)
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

test('[SEND-001][SURFACE-006][CONT-004][CONT-008][CONT-013][CONT-016][CONT-027][FORM-001] Business Stop and revocations hold due work for owner cancellation, and readers’ letters to an agent decide who gets the next issue', async ({}, info) => {
  test.setTimeout(360000)
  const changes = ['Business Stop', 'consent revoked', 'agent revoked']
  await independentSteps([...changes.map((stop): [string, () => Promise<void>] => [
    stop, () => newsletter(['held@example.test'], async site => {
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
    }),
  ]), ['an agent finishes readers’ letters', answerReaders], ['no answer tells whether an address is on the list', sameForEveryAddress],
  ['an agent lists who has left, and how', followDepartures], ['a waiting copy follows a reader who moves', followMovedReaders],
  ['an owner reads a letter with its products from the shop where the request waits, and that form leaves', () => letterProducts(info)],
  ['a stop said to any tool of the company ends Mango’s letters, and Mango hands its own on', companyStops],
  ['more time follows a confirmed move but never revives a withdrawn copy', delayedMoves],
  ['only one copy follows an owner-approved join during review', delayedJoin]])
})
