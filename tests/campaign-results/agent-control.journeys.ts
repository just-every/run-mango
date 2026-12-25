import { test, expect } from '@playwright/test'
import { commit, error, fresh, newsletter, sendTime } from './agent-newsletter'

const cancel = 'mango.issues.cancel'
const eligibility = 'mango.issues.eligibility'
const tomorrow = () => sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00'
const automatic = { id: 'default', class: '*', do: 'autonomous' }

test('[SURFACE-006][AUD-007] company controls cancellation and aggregate evidence independently of sending', async () => {
  await newsletter(['reader@example.test'], async site => {
    expect(await site.status('mango.forms.report', {}, 'reports:read')).toBe(403)
    const { forms, allowances } = await site.tool('mango.forms.report', {}, 'forms:read')
    expect(allowances).toEqual((await site.api('/api/audience/signup-allowance')).levels)
    expect(forms).toContainEqual(expect.objectContaining({ page: '/subscribe', views: 1, submissions: 1, confirmations: 1 }))
    const { preview } = await site.tool('mango.audiences.list', { audience_id: 'newsletter' }, 'campaigns:read')
    expect(preview).toMatchObject({ id: 'newsletter', eligible_count: 1 })
    const send_at = tomorrow()
    const first = await site.draft({ send_at })
    const { campaign_id, revision_id } = first
    const ids = { campaign_id, revision_id }
    const evidence = async () => (await site.tool(eligibility, ids, 'reports:eligibility')).evidence
    expect(await evidence()).toBeNull()
    expect((await site.send(commit(first))).result.structuredContent.scheduled).toBe(true)
    expect(await site.status(eligibility, ids, 'reports:read campaigns:read campaigns:send')).toBe(403)
    const args = { ...ids, ...fresh() }
    expect(await site.status(cancel, args, 'campaigns:write campaigns:send')).toBe(403)
    const stop = () => site.call(cancel, args, 'campaigns:cancel')
    const stopped = await stop()
    expect(stopped.decision.disposition).toBe('autonomous')
    expect(stopped.result.structuredContent).toMatchObject({ ...ids, cancelled: true })
    await site.reopen()
    expect((await stop()).result.structuredContent).toEqual(stopped.result.structuredContent)
    expect(await evidence()).toEqual(await site.evidence(first))
    expect(await evidence()).toMatchObject({ atApproval: 1, steps: [{ pending: 0, checked: 0, unknown: 1, atDispatch: null }] })
    expect((await site.report(campaign_id)).results).toMatchObject({ skipped: 1, accepted: 0 })

    const replacement = await site.draft({ subject: 'Corrected market hours', send_at })
    const page = offset => site.tool('mango.newsletter.report', { limit: 1, offset }, 'reports:read')
    expect(await page(0)).toMatchObject({ issue_total: 2, next_offset: 1, issues: [{ campaign_id: replacement.campaign_id }] })
    expect(await page(1)).toMatchObject({ issue_total: 2, next_offset: null, issues: [{ campaign_id }] })
    expect((await site.send(commit(replacement))).result.structuredContent.scheduled).toBe(true)
    const request = () => site.call(cancel, { campaign_id: replacement.campaign_id, revision_id: replacement.revision_id, ...fresh() }, 'campaigns:cancel')
    await site.policy([automatic, { id: 'deny', class: 'live', do: 'blocked' }])
    expect(error(await request())).toBe('policy_blocked')
    await site.policy([automatic, { id: 'sign', class: 'live', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    const pending = await request()
    expect(pending.result.resultType).toBe('input_required')
    expect((await site.report(replacement.campaign_id)).state).toBe('scheduled')
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    expect((await site.report(replacement.campaign_id)).state).toBe('cancelled')
    await site.policy([automatic])
    const human = await site.draft({ send_at })
    await site.api('/api/campaigns/' + human.campaign_id + '/approve', 'POST', {
      revisionId: human.revision_id, savedAt: human.saved_at, idempotencyKey: crypto.randomUUID(),
    })
    const refused = await site.tool(cancel, { campaign_id: human.campaign_id, revision_id: human.revision_id, ...fresh() }, 'campaigns:cancel')
    expect(refused.cancelled).toBe(false)
    expect((await site.report(human.campaign_id)).state).toBe('scheduled')

    // The agent moves the newsletter to Dublin. The approved letter keeps its moment; what it proposes next is read there.
    const zone = 'mango.settings.time_zone', dublin = { time_zone: 'Europe/Dublin', ...fresh() }
    const setting = async () => (await site.tool('mango.setup.status', {}, 'setup:read')).newsletter_time_zone
    expect(await setting()).toMatchObject({ time_zone: 'Australia/Brisbane', chosen_by_owner: false, ask_owner: expect.stringMatching(/Ask the owner/) })
    const denied = await site.call(zone, dublin, 'setup:read campaigns:write')
    expect(denied.status).toBe(403)
    expect(JSON.stringify(denied.body)).toContain('settings:write')
    const moment = async () => (await site.owner(human.campaign_id)).steps[0].scheduledAt
    const approved = await moment()
    expect(approved).toBe(human.scheduled_at)
    const proposed = await site.draft({ subject: 'Spring planting', send_at })
    expect(await site.tool(zone, dublin, 'settings:write')).toMatchObject({ time_zone: 'Europe/Dublin', previous_time_zone: 'Australia/Brisbane',
      scheduled_letters_unchanged: 1, timed_drafts_unchanged: 1, recurring_schedules_unchanged: 0,
      note: expect.stringMatching(/1 scheduled or approved letter keeps the exact moment/) })
    expect(await setting()).toEqual({ time_zone: 'Europe/Dublin', chosen_by_owner: true, ask_owner: null })
    expect(await moment()).toBe(approved)
    expect(await site.review(proposed.campaign_id)).toMatchObject({ scheduled_at: approved,
      local_schedule: { time_zone: 'Australia/Brisbane', send_at }, newsletter_time_zone: 'Europe/Dublin' })
    const year = new Date().getUTCFullYear() + 1
    for (const [local, utc] of [['01-15T10:00', '01-15T10:00:00.000Z'], ['07-15T10:00', '07-15T09:00:00.000Z']]) {
      expect(await site.draft({ campaign_id: proposed.campaign_id, send_at: `${year}-${local}` })).toMatchObject({
        scheduled_at: `${year}-${utc}`, local_schedule: { time_zone: 'Europe/Dublin', send_at: `${year}-${local}` } })
    }
    await site.api('/api/campaigns/' + human.campaign_id + '/cancel', 'POST', {})
    await site.revokeConsent()
    expect(await site.status(cancel, args, 'campaigns:cancel')).toBe(401)
    expect(await site.status(eligibility, ids, 'reports:eligibility')).toBe(401)
    expect(await site.status('mango.forms.report', {}, 'forms:read')).toBe(401)
    expect(site.marketing()).toHaveLength(0)
  })
})

test('[SEND-001][SURFACE-005] recipient authority covers the whole list across report pages and pacing windows', async () => {
  await newsletter([], async site => {
    const count = 125 // The test installation allows 120 email handoffs per minute.
    const csv = 'Email Address,Email Marketing Status,OPTIN_TIME,CONFIRM_TIME\n' +
      Array.from({ length: count }, (_, i) => `garden${i}@example.test,subscribed,2026-09-01 10:00:00,2026-09-01 10:05:00`).join('\n')
    const { fingerprint } = await site.api('/api/audience/import-preview', 'POST', {
      files: [{ name: 'readers.csv', preset: 'csv-subscribed', csv }],
      consent: { brandOrLegalSender: 'Mango Garden', messageCategory: 'newsletter', frequencyDisclosure: 'Monthly',
        destinationJurisdiction: 'AU', consentText: 'Send me the Mango Garden letter.', consentVersion: 'v1' },
    })
    let { job } = await site.api('/api/audience/imports', 'POST', { fingerprint })
    while (['queued', 'applying'].includes(job.state)) {
      job = (await site.api('/api/audience/imports/' + job.id + '/resume', 'POST', {})).job
    }
    expect(job.state).toBe('completed')
    const report = await site.tool('mango.newsletter.report', { limit: 1 }, 'reports:read')
    expect(report.list.contacts_by_status.subscribed).toBe(count)
    // One minute is too short for 125 letters at this pace. Mango stops the letter and names a time, and only the next save changes it.
    const at = tomorrow(), later = (days: number) => sendTime(Date.parse(at + 'Z') - 10 * 3600000 + days * 86400000)
    const short = await site.draft({ send_at: at, send_by: at.replace(/..$/, minute => String(Number(minute) + 1).padStart(2, '0')) })
    expect(short).toMatchObject({ ready_to_schedule: false, blockers: [{ check: 'schedule.pace', next_step: expect.stringContaining(short.sending_time.feasible_send_by) }] })
    // A draft prepared from it as a recurring letter keeps that minute, and the agent hears the same about it.
    const recurrence = `/api/campaigns/${short.campaign_id}/recurrence`, next = Date.now() + 3 * 3600000
    await site.api(recurrence, 'PUT', { cadence: 'weekly', timezone: 'Australia/Brisbane', firstLocalSend: sendTime(next) })
    await site.tick()
    const prepared = await site.review((await site.api(recurrence)).latestDraft.campaignId)
    expect(prepared).toMatchObject({ ready_to_schedule: false, local_schedule: { send_at: sendTime(next), send_by: sendTime(next + 60000) },
      blockers: [{ check: 'schedule.pace', next_step: expect.stringContaining(prepared.sending_time.feasible_send_by) }] })
    await site.api(recurrence, 'DELETE')
    const draft = await site.draft({ campaign_id: short.campaign_id, send_at: at, send_by: short.sending_time.feasible_send_by })
    expect(draft).toMatchObject({ ready_to_schedule: true, eligible_recipients: count })
    const limit = max => site.policy([{ id: 'otherwise', class: '*', do: 'blocked' },
      ...['standard', 'commitment', 'live'].map(name => ({ id: name, class: name, do: 'autonomous' })),
      { id: 'readers', class: 'external', max, do: 'autonomous' }])
    await limit(count - 1)
    expect(error(await site.send(commit(draft)))).toBe('policy_blocked')
    await limit(count)
    const answer = await site.send(commit(draft))
    expect(answer.result.structuredContent.blockers).toBeUndefined()
    expect(answer.result.structuredContent).toMatchObject({ scheduled: true, recipients: count })
    const { campaign_id, revision_id } = draft
    expect((await site.report(campaign_id)).results).toMatchObject({ queued: count, accepted: 0 })
    // A second letter the next morning would miss these readers. One three weeks later is no trouble.
    const near = async (days: number) => (await site.draft({ send_at: later(days) })).advisories.find(item => item.check === 'schedule.overlap')?.says
    expect(await near(1)).toContain(`${count} people would get both`)
    expect(await near(21)).toBeUndefined()
    expect((await site.tool(cancel, { campaign_id, revision_id, ...fresh() }, 'campaigns:cancel')).cancelled).toBe(true)
    expect((await site.report(campaign_id)).results).toMatchObject({ skipped: count, queued: 0 })
    expect(site.marketing()).toHaveLength(0)
  })
})
