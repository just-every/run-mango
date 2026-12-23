import { expect } from '@playwright/test'
import { commit, error, fresh, newsletter } from './agent-newsletter'

const readers = ['ana', 'ben', 'cam'].map(name => name + '@example.test')
const write = 'campaigns:write', read = 'campaigns:read'
const hour = 3600000, day = 24 * hour

/** The owner sees what a manager would have sent beside what scripts sent, and nothing goes out. */
export async function switchOn() {
  await newsletter(readers, async site => {
    const now = Date.now(), at = (offset: number) => new Date(now + offset).toISOString()
    const page = () => site.api('/api/switch-on?days=30')
    const record = args => site.tool('mango.switchon.record', { ...args, ...fresh() }, write)
    const load = args => site.tool('mango.switchon.load', { source: 'Weekly script', ...args, ...fresh() }, write)
    const unload = (load_id: string) => site.tool('mango.switchon.load', { remove_load_id: load_id, ...fresh() }, write)
    const mineNow = async () => (await site.tool('mango.switchon.read', {}, read)).proposals
    const upload = async (csv: string, fields = {}) => {
      const form = new FormData()
      for (const [name, value] of Object.entries({ source: 'Weekly script', ...fields })) form.set(name, value as string)
      form.set('file', new File([csv], 'sent.csv', { type: 'text/csv' }))
      const response = await site.ownerForm('/api/switch-on/loads', form)
      return { status: response.status, body: await response.json() }
    }
    const before = { sends: site.edge.sends.length, contacts: (await site.api('/api/audience')).total, campaigns: await site.api('/api/campaigns') }

    // A proposal with nothing loaded: unknown, never zero.
    const issue = { ref: 'market-day', send_at: at(-5 * day), subject: 'Market day', words: 'Blood oranges this week.', audience_id: 'newsletter', needs_from_owner: ['Say whether the weekly script still runs.'] }
    // A field the tool does not have stops the call before it runs, and the same key still works.
    const key = fresh()
    const mistaken = await site.call('mango.switchon.record', { ...issue, send_time: issue.send_at, ...key }, write)
    expect(mistaken.result._meta['com.runeditrun/error']).toMatchObject({ code: 'undeclared_arguments', arguments: ['send_time'], accepts: expect.arrayContaining(['send_at']) })
    expect((await page()).proposals).toEqual([])
    expect(await site.tool('mango.switchon.record', { ...issue, ...key }, write)).toMatchObject({ people: 3, counted_by: 'mango', sent: 0 })
    let report = await page()
    expect(report.totals).toMatchObject({ proposed: { messages: 1, copies: 3 }, outside: { loaded: false }, collisions: { state: 'unknown', people: 0 } })
    expect(report.proposals[0]).toMatchObject({ words: 'Blood oranges this week.', collision: { state: 'unknown' } })
    expect(report.needs.map(need => need.text)).toEqual(expect.arrayContaining([issue.needs_from_owner[0], expect.stringContaining('Load a file')]))

    // The answer for the owner names its period, and without a log says unknown rather than clear.
    const replay = (args = {}) => site.tool('mango.switchon.read', args, read)
    const measure = (answer, label: string) => answer.measures.find(item => item.label.startsWith(label))
    let answer = await replay({ from: at(-6 * day), to: at(-4 * day) })
    expect(answer).toMatchObject({ basis: 'replay', period: { from: at(-6 * day), to: at(-4 * day) }, cases: 1, url: expect.stringMatching(/\/app\/switch-on\?days=7$/),
      headline: expect.stringContaining('who was already written to is unknown'), examples: [{ title: 'Market day', old: 'unknown', better: null }] })
    expect(answer.not_compared[0]).toContain('No log')
    expect(measure(answer, 'People written to twice in all').new).toBe('unknown, at most 3')
    // A period with nothing recorded has nothing to compare, and never counts the message next to it.
    answer = await replay({ from: at(-4 * day), to: at(-3 * day) })
    expect(answer).toMatchObject({ cases: 0, examples: [], proposals: [], headline: expect.stringContaining('nothing to compare yet') })
    expect(answer.measures.every(item => item.better === null)).toBe(true)
    expect(error(await site.call('mango.switchon.read', { from: at(-91 * day) }, read))).toBe('invalid_arguments')

    // A complete log of another month says nothing about this one.
    const older = await load({ from: at(-60 * day), to: at(-50 * day), complete: true, rows: [{ to: readers[0], sent_at: at(-55 * day), subject: 'Spring greens' }] })
    expect((await page()).totals).toMatchObject({ outside: { loaded: false }, collisions: { state: 'unknown' } })
    await site.api('/api/switch-on/loads/' + older.load_id, 'DELETE')

    // The manager loads a partial log. Every bad row comes back and the overlap is a lower bound.
    const partial = await load({ from: at(-10 * day), to: at(-hour), complete: true, rows: [
      { to: readers[0], sent_at: at(-5 * day - 3 * hour), subject: 'Oranges are in' },
      { to: 'stranger@example.test', sent_at: at(-5 * day - 3 * hour), subject: 'Oranges are in' },
      { to: 'nobody', sent_at: at(-5 * day), subject: 'Oranges are in' },
      { to: readers[1], sent_at: '2026-02-31 09:00', subject: 'Oranges are in' },
    ] })
    expect(partial).toMatchObject({ rows_read: 4, rows_kept: 2, rows_bad: 2 })
    expect(partial).not.toHaveProperty('not_in_mango')
    expect(partial.bad.flatMap(item => item.rows).sort()).toEqual([3, 4])
    report = await page()
    expect(report.totals).toMatchObject({ outside: { messages: 1, sent: 2 }, mango: { sent: 0 }, collisions: { state: 'overlap', people: 1, atLeast: true } })
    const mine = await site.tool('mango.switchon.read', {}, read)
    expect(mine.proposals[0]).toMatchObject({ ref: 'market-day', near: [{ subject: 'Oranges are in', sent: 2 }] })
    // Where the scripts wrote and nothing was recorded for Mango, the old way did better.
    const far = await load({ rows: [{ to: readers[2], sent_at: at(-12 * day), subject: 'Cam, your box' }] })
    answer = await replay()
    expect(answer).toMatchObject({ cases: 2, examples: [{ title: 'Market day', better: null }, { title: 'Weekly script', old: '1 email sent', better: 'old' }] })
    expect(measure(answer, 'Script sends')).toMatchObject({ old: '1', new: '0', better: 'old' })
    expect(measure(answer, 'Issues that would have waited')).toMatchObject({ new: '0 of 1' })
    await unload(far.load_id)
    // The manager sees what the owner sees, without learning who Mango holds.
    expect(mine.proposals[0].collision).toMatchObject({ state: 'possible', people_at_most: 3, reasons: ['Some loaded rows could not be read.'], with: [{ from: 'Weekly script', sent: 2 }] })
    await record({ ref: 'plan', send_at: at(-20 * day), subject: 'Oranges are in', words: 'Oranges.', audience_id: 'newsletter' })
    const guesses = []
    for (const to of [readers[0], 'stranger@example.test']) {
      const { load_id } = await load({ from: at(-40 * day), to: at(-hour), complete: true, rows: [{ to, sent_at: at(-20 * day), subject: 'Guess' }] })
      guesses.push((await mineNow()).map(row => row.collision))
      await unload(load_id)
    }
    expect(guesses[0]).toEqual(guesses[1])
    expect(guesses[0][0]).toMatchObject({ state: 'possible', with: [{ subject: 'Guess' }, { subject: 'Oranges are in' }] })
    // Two of its own proposals to the same people show on both sides.
    await record({ ref: 'plan', send_at: at(-5 * day + hour), subject: 'Second', words: 'Again.', audience_id: 'newsletter' })
    expect((await mineNow())[0].collision).toMatchObject({ state: 'overlap', own_plan: [{ ref: 'plan', people: 3 }] })
    expect((await page()).proposals[0].collision).toMatchObject({ people: 3, with: expect.arrayContaining([expect.objectContaining({ origin: 'plan', people: 3 })]) })
    await record({ ref: 'plan', remove: true })

    // The owner loads the whole log and removes the bad one. Shared copies count once.
    const log = 'Email,Sent At,Subject,Status\n' + [
      [readers[0], at(-5 * day - 3 * hour), 'Oranges are in', 'delivered'], ['stranger@example.test', at(-5 * day - 3 * hour), 'Oranges are in', 'sent'],
      [readers[1], at(-5 * day - 3 * hour), 'Oranges are in', 'bounced'],
    ].map(row => row.join(',')).join('\n')
    const covers = { from: at(-10 * day), to: at(-hour), complete: 'yes' }
    expect((await upload(log.replace(/T(\S+?)Z/g, ' $1'), covers)).body).toMatchObject({ rows_kept: 0, bad: [{ reason: 'Sent time has no time zone', count: 3 }] })
    expect((await upload('name\nAna', covers)).status).toBe(400)
    expect(await upload(log, covers)).toMatchObject({ status: 201, body: { rows_kept: 3, rows_bad: 0 } })
    expect((await page()).totals.outside).toMatchObject({ messages: 1, sent: 2, refused: 1 })
    for (const { id, badRows } of (await page()).loads) if (badRows) await site.api('/api/switch-on/loads/' + id, 'DELETE')
    report = await page()
    expect(report.totals.collisions).toEqual({ state: 'overlap', people: 1, atLeast: false })
    // Asked what would have happened had Mango done it, the answer says that two copies need both to have gone out.
    expect((await replay()).headline).toMatch(/from your scripts\. If both had gone out, at most \d people would have been written to twice\.$/)
    expect(report.outside).toMatchObject([{ subject: 'Oranges are in', sent: 2, refused: 1, collides: true }])

    // One send across midnight UTC is one send, also when two loads split one copy there.
    const midnight = Math.floor(now / day) * day - 15 * day
    const night = (to: string, offset: number, status = 'sent') => ({ to, id: 'night-1', sent_at: new Date(midnight + offset).toISOString(), subject: 'Night', status })
    const halves = [await load({ rows: [night(readers[2], -5000), night(readers[1], 60000)] }), await load({ rows: [night(readers[2], 5000, 'delivered')] })]
    expect((await page()).outside.filter(row => row.subject === 'Night')).toMatchObject([{ sent: 2, first: midnight - 5000, last: midnight + 60000 }])
    for (const { load_id } of halves) await unload(load_id)

    // One broadcast ID covers everyone in it, and the time a row was written is not the time it was sent.
    await record({ ref: 'autumn', send_at: at(-20 * day), subject: 'Autumn box', words: 'Squash and pears.', audience_id: 'newsletter' })
    const broadcast = await upload('created_at;id;email;sent_at;subject\n' + readers.map(to =>
      [at(-60 * day), 'broadcast-7', to, at(-20 * day - hour), 'Squash is in'].join(';')).join('\n'), { from: at(-22 * day), to: at(-18 * day), complete: 'yes' })
    expect(broadcast).toMatchObject({ status: 201, body: { rows_kept: 3, rows_repeated: 0, rows_bad: 0 } })
    expect((await page()).proposals.find(item => item.ref === 'autumn')).toMatchObject({ people: 3, collision: { state: 'overlap', people: 3 } })
    await site.api('/api/switch-on/loads/' + broadcast.body.load_id, 'DELETE')
    await record({ ref: 'autumn', remove: true })

    // People copied in are not read, so that file never counts as the whole log.
    await record({ ref: 'autumn', send_at: at(-20 * day), subject: 'Autumn box', words: 'Squash and pears.', audience_id: 'newsletter' })
    const copied = await upload('to,cc,sent_at,subject\nstranger@example.test,' + readers[0] + ',' + at(-20 * day - hour) + ',Squash is in', { from: at(-22 * day), to: at(-18 * day), complete: 'yes' })
    expect(copied).toMatchObject({ status: 201, body: { rows_kept: 1 } })
    report = await page()
    expect(report.loads.find(item => item.id === copied.body.load_id).complete).toBeFalsy()
    expect(report.proposals.find(item => item.ref === 'autumn').collision.state).toBe('unknown')
    await site.api('/api/switch-on/loads/' + copied.body.load_id, 'DELETE')
    await record({ ref: 'autumn', remove: true })

    // Welcome mail reaches each person who confirmed in the window. Replacing a ref never doubles it.
    const welcome = { ref: 'welcome', signed_up_from: at(-day), signed_up_to: at(day), subject: 'Welcome', words: 'Good to have you.' }
    await record({ ...welcome, words: 'First words' })
    expect(await record(welcome)).toMatchObject({ kind: 'welcome', people: 3 })
    expect(error(await site.call('mango.switchon.record', { ref: 'lost', send_at: at(-day), subject: 'Lost', words: 'Lost', ...fresh() }, write))).toBe('invalid_arguments')
    expect((await page()).proposals).toHaveLength(2)
    expect(await record({ ref: 'welcome', remove: true })).toMatchObject({ removed: true })

    // Another agent cannot read or withdraw this manager's proposals.
    const other = await site.otherAgent('mango.switchon.read', {}, read)
    expect(other.result.structuredContent.proposals).toEqual([])
    await site.otherAgent('mango.switchon.record', { ref: 'market-day', remove: true, ...fresh() }, write)
    expect((await page()).proposals).toHaveLength(1)

    // Nothing was sent, enrolled, added or scheduled.
    expect(site.edge.sends).toHaveLength(before.sends)
    expect(site.marketing()).toHaveLength(0)
    expect((await site.api('/api/audience')).total).toBe(before.contacts)
    expect(await site.api('/api/campaigns')).toEqual(before.campaigns)

    // An erased person leaves both sides, and loading the same log again does not bring them back.
    const { contacts } = await site.api('/api/contacts/search?address=' + encodeURIComponent(readers[0]))
    let { receipt } = await site.api('/api/contacts/' + contacts[0].id, 'DELETE')
    while (receipt.state === 'pending') receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    report = await page()
    expect(report.proposals[0]).toMatchObject({ people: 2, collision: { state: 'clear', people: 0 } })
    expect(report.totals.outside.sent).toBe(2)
    expect((await upload(log, covers)).body).toMatchObject({ not_in_mango: 2 })
    expect((await page()).totals.collisions.people).toBe(0)

    // A clear day stops being clear beside a message without counted people, or a saved customer flow.
    await record({ ref: 'trial-day', send_at: at(-5 * day + hour), subject: 'Three days left', words: 'Your trial ends soon.', audience: 'People in a trial', people: 40 })
    const [beside] = await mineNow()
    expect(beside.collision).toMatchObject({ state: 'possible', reasons: ['Another message planned near this one has no people Mango could count.'] })
    expect((await page()).proposals[0].collision).toMatchObject({ state: 'unknown', reasons: beside.collision.reasons })
    await record({ ref: 'trial-day', remove: true })
    expect((await page()).proposals[0].collision.state).toBe('clear')
    await site.tool('mango.flows.draft', { name: 'Trial', trigger: 'trial.started', goal_event: 'subscription.created',
      messages: [{ subject: 'Three days left', preheader: 'A short note', html: '<p>Your trial ends soon.</p>', delay_hours: 264 }], ...fresh() }, 'flows:write')
    report = await page()
    expect(report).toMatchObject({ customerFlows: 1, totals: { collisions: { state: 'unknown' } }, proposals: [{ collision: { state: 'unknown', reasons: [expect.stringContaining('A customer flow is saved.')] } }] })
    expect(await site.tool('mango.switchon.read', {}, read)).toMatchObject({ customer_flows_not_compared: 1, proposals: [{ collision: { reasons: report.proposals[0].collision.reasons } }] })

    // A send of Mango's own that may have gone out is never called clear, even once the lookup has given up.
    await site.waitForHandoff()
    site.edge.loseResponseFor(readers[1])
    expect((await site.send(commit(await site.draft()))).result.structuredContent.scheduled).toBe(true)
    const database = await site.database('DB')
    const lost = () => database.prepare("SELECT id FROM recipient_steps WHERE transport_disposition='handoff-unknown'").first('id')
    await expect.poll(async () => { await site.tick(); return lost() }, { timeout: 30000 }).toBeTruthy()
    // Time passing is ours to play: the send is now as old as the proposal and its lookup window is over.
    await database.prepare("UPDATE recipient_steps SET transport_disposition='failed',last_error_code='outcome-unconfirmed',handoff_started_at=?,first_attempt_at=? WHERE id=?")
      .bind(now - 5 * day, now - 5 * day, await lost()).run()
    report = await page()
    expect(report.totals.mango).toMatchObject({ unknown: 1 })
    expect(report.proposals[0]).toMatchObject({ people: 2, collision: { state: 'unknown', people: 0, possible: 1, reasons: expect.arrayContaining(['Some matching rows do not say whether the message was sent.']) } })
  })
}
