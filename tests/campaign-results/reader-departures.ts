import { expect } from '@playwright/test'
import { fresh, newsletter } from './agent-newsletter'

const left = 'mango.subscribers.left', read = 'subscribers:read'

/** An agent keeps another tool in step: who left, when and how, page by page. */
export async function followDepartures() {
  const [stopped, spam, bounced, blocked, returns, erased, unsure, between, later, stays] = ['stopped', 'spam', 'bounced', 'blocked', 'returns', 'erased', 'unsure', 'between', 'later', 'stays'].map(name => name + '@example.test')
  const cleaned = 'cleaned@example.test'
  await newsletter([stopped, spam, bounced, blocked, returns, erased, unsure, between, later, stays], async site => {
    const db = await site.database('DB')
    const since = new Date(Date.now() - 3600000).toISOString()
    // Every other answer is checked for holding no address. This one tool gives them, so its call goes past that check.
    const call = async (args: Record<string, unknown>) => (await site.delegate(read))(left, { since, ...args })
    const page = async (args: Record<string, unknown> = {}) => {
      const { result } = await call(args)
      expect(result.isError).toBeFalsy()
      expect(result._meta['com.runeditrun/untrusted']).toBe(true)
      return result.structuredContent
    }
    const refusal = async (args: Record<string, unknown>) => (await call(args)).result._meta['com.runeditrun/error'].code
    const contact = async (email: string) => (await db.prepare('SELECT contact_id id FROM contact_email_addresses WHERE email=?').bind(email).first())?.id
    const report = (to: string, kind: string, at: number, extra = {}) =>
      site.notify({ to, at, messageId: 'departure', body: { custom_args: { mango_handoff_key: 'departure', ...extra } } }, [kind])

    expect(await page()).toMatchObject({ left: [], more: false, cursor: null })
    expect(await site.status(left, { since }, 'preferences:read subscribers:write')).toBe(403)
    for (const wrong of [{ since: '2026-01-31T09:00:00' }, { since: '2999-01-31T09:00:00Z' }, { cursor: 'page two' }, { limit: 51 }]) expect(await refusal(wrong)).toBe('invalid_arguments')

    // Two provider reports of the same second share one time, and the pages still part them.
    const reported = Date.now()
    await report(spam, 'spamreport', reported)
    await report(bounced, 'bounce', reported, { type: 'bounce' })
    await expect.poll(async () => (await page()).left.length, { timeout: 20000 }).toBe(2)
    for (const email of [stopped, returns, erased]) await site.optOut(email)
    const { job } = await site.api('/api/audience/bulk', 'POST', { contactIds: [await contact(blocked)], action: 'suppress', channel: 'email' })
    await site.api('/api/audience/bulk/' + job.id + '/resume', 'POST', {})
    const importing = 'data:import subscribers:read'
    const { plan_id } = await site.tool('mango.data.import_plan', { files: [{ name: 'cleaned.csv', source: 'mailchimp-cleaned', text: `Email Address,CLEAN_TIME\n${cleaned},2024-03-01 00:00:00\n` }], ...fresh() }, importing)
    while (!(await site.tool('mango.data.import_apply', { plan_id, ...fresh() }, importing)).done);
    // An address that was already blocked before Mango kept times and reasons.
    await db.prepare("UPDATE contact_email_addresses SET channel_status='suppressed',channel_status_at=NULL WHERE email=?").bind(unsure).run()

    const seen: any[] = []
    let answer = await page({ limit: 2 })
    // Somebody leaves between two pages, and an address without a time comes first and only once.
    await site.optOut(between)
    for (;;) {
      expect(answer.left.length).toBeLessThanOrEqual(2)
      seen.push(...answer.left)
      if (!answer.more) break
      answer = await page({ limit: 2, cursor: answer.cursor })
    }
    expect(seen.map(row => row.email).sort()).toEqual([stopped, spam, bounced, blocked, returns, erased, unsure, between, cleaned].sort())
    expect(seen[0]).toEqual({ email: unsure, left_at: null, left_at_is: 'not_known', way: 'not_known' })
    const row = (email: string) => seen.find(item => item.email === email)
    const second = new Date(Math.floor(reported / 1000) * 1000).toISOString()
    expect(row(spam)).toEqual({ email: spam, left_at: second, left_at_is: 'as_recorded', way: 'complained' })
    expect(row(bounced)).toEqual({ email: bounced, left_at: second, left_at_is: 'as_recorded', way: 'bounced' })
    for (const email of [stopped, returns, erased, between]) expect(row(email)).toMatchObject({ way: 'unsubscribed', left_at_is: 'as_recorded', left_at: expect.any(String) })
    expect(row(blocked)).toMatchObject({ way: 'blocked_by_owner', left_at_is: 'as_recorded' })
    // The import says when Mango learned of it, not when the earlier tool took the address off.
    expect(row(cleaned)).toMatchObject({ way: 'removed_at_provider', left_at_is: 'at_the_latest' })

    // The last cursor carries on later: only who left since then.
    const { cursor } = answer
    expect(await page({ cursor })).toMatchObject({ left: [], more: false, cursor })
    await site.optOut(later)
    expect((await page({ cursor })).left).toMatchObject([{ email: later, way: 'unsubscribed' }])

    // Who confirmed again is no longer gone. Who was erased is never named, also while the deletion runs.
    await site.signup(returns)
    let { receipt } = await site.api('/api/contacts/' + await contact(erased), 'DELETE')
    expect(receipt.state).toBe('pending')
    expect(await refusal({})).toBe('erasure_in_progress')
    for (let turn = 0; receipt.state === 'pending' && turn < 500; turn++) receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    expect((await page()).left.map(item => item.email).sort()).toEqual([stopped, spam, bounced, blocked, unsure, between, cleaned, later].sort())
    expect((await site.tool('mango.subscribers.stops', { emails: [erased, returns] }, read)).answers).toMatchObject([{ stop: { how_far: 'marketing_email' } }, { stop: null }])

    // A second record about the same address brings it again, with both ways.
    await report(stopped, 'spamreport', Date.now() + 2000)
    await expect.poll(async () => (await page({ cursor })).left.at(-1), { timeout: 20000 }).toMatchObject({ email: stopped, way: 'complained', also: ['unsubscribed'] })
  })
}
