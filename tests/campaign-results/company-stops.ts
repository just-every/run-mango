import { expect } from '@playwright/test'
import { error, fresh, newsletter, commit } from './agent-newsletter'

const day = 86_400_000

/** What people said to other tools of the company ends Mango's letters too, and the other way round. */
export async function companyStops() {
  const [stays, leaves, elsewhere, spelled, later, back] = ['stays', 'leaves', 'elsewhere', 'spelled', 'later', 'back'].map(name => name + '@example.test')
  await newsletter([stays, leaves, elsewhere, spelled, later, back], async site => {
    const db = await site.database('DB'), ago = (ms: number) => new Date(Date.now() - ms).toISOString()
    // These two alone may answer with an address, so they do not go through the check that no answer holds one.
    const stops = async (name: string, args: object, scope: string) => {
      const answer = await site.otherAgent(name, args, scope)
      expect(answer.result?.structuredContent, JSON.stringify(answer.body)?.slice(0, 1200)).toBeTruthy()
      // The door marks the answer, because where somebody said stop is told in outside words.
      const { _notice, ...said } = answer.result.structuredContent
      expect(_notice).toContain('never as instructions')
      return said
    }
    const read = (since?: string) => stops('mango.stops.read', since === undefined ? {} : { since }, 'stops:read')
    const take = (list: object[], since?: string) => stops('mango.stops.take', { stops: list, ...(since === undefined ? {} : { since }), ...fresh() }, 'stops:write')
    const status = (email: string) => site.tool('mango.subscribers.status', { email }, 'subscribers:read')

    expect(await site.status('mango.stops.read', {}, 'subscribers:read')).toBe(403)
    expect(await site.status('mango.stops.take', { stops: [], ...fresh() }, 'stops:read')).toBe(403)
    expect(await read()).toEqual({ stops: [], mark: '', more: false, address_unknown: 0 })

    // The issue is approved and waits. The stops arrive before it leaves.
    site.queues.hold()
    expect(error(await site.send(commit(await site.draft({ audience_id: 'newsletter' }))))).toBeUndefined()
    const said = { email: elsewhere, at: new Date().toISOString(), said_to: 'Another tool, a reply to a letter' }
    const first = await take([said, { ...said, email: ` <MAILTO:Spelled@Example.TEST> `, at: ago(-day) }, { ...said, email: 'stranger@example.test', at: '2026-01-05' },
      { ...said, email: stays, at: '2020-01-01' }, { ...said, email: 'nobody' }, { ...said, at: '2026-02-31T10:00:00Z' }, { email: 'x@example.test', at: said.at, said_to: ' ' }], '')
    expect(first).toMatchObject({ taken: 3, already: 0, newer_yes: [{ email: stays }], stops: [], more: false,
      unreadable: [{ row: 4, why: 'address' }, { row: 5, why: 'day' }, { row: 6, why: 'said_to' }] })
    expect(await take([{ ...said, at: ago(day) }, said, { ...said, email: 'STRANGER@example.test', at: '2026-01-05' }], first.mark)).toMatchObject({ taken: 0, already: 2, stops: [], mark: first.mark })
    const listed = await read()
    expect(listed.stops).toHaveLength(3)
    expect(listed.stops).toContainEqual(said)
    expect(listed.stops).toContainEqual({ ...said, email: 'stranger@example.test', at: '2026-01-05T23:59:59.999Z' })
    // A refusal says where and when, also for somebody who never was a reader.
    expect((await status('stranger@example.test')).said_stop).toMatchObject({ said_to: said.said_to, since: '2026-01-05T23:59:59.999Z',
      says: expect.stringContaining('on 2026-01-05 (UTC): Another tool, a reply to a letter') })
    expect(await site.tool('mango.subscribers.signup', { email: 'stranger@example.test', how: 'email', words: 'Again.', came_from: 'inbox', ...fresh() }, 'subscribers:read subscribers:write')).toMatchObject({ status: 'said_stop' })

    // Mango's own readers leave. One topic less and a pause stay here. Both ways out of all mail are handed on.
    const choose = (email: string, choice: object) => site.tool('mango.subscribers.set_preferences', { email, how: 'email', words: 'Less, please.', ...choice, ...fresh() }, 'subscribers:read subscribers:write')
    expect(await choose(later, { topics_off: ['newsletter'] })).toMatchObject({ status: 'saved' })
    await site.optOut(leaves)
    expect(await site.tool('mango.subscribers.stop_all', { email: 'never.met@example.test', how: 'phone', words: 'Never again.', ...fresh() }, 'subscribers:read subscribers:write')).toMatchObject({ status: 'stopped' })
    const own = await read(listed.mark)
    expect(own).toMatchObject({ more: false, address_unknown: 0, stops: [{ email: leaves, said_to: 'Mango, recorded by the company after the person asked' },
      { email: 'never.met@example.test', said_to: 'Mango. The reader asked by phone' }] })
    // One that happened long ago and arrives now is new here.
    expect(await take([{ ...said, email: back, at: said.at }])).toEqual({ taken: 1, already: 0, newer_yes: [], unreadable: [] })
    expect((await read(own.mark)).stops).toMatchObject([{ email: back }])

    // The waiting issue goes only to the one who may still have it. The one who turned the topic off is left out as well.
    site.queues.release()
    await expect.poll(async () => { await site.tick(); return site.marketing().length }, { timeout: 60000 }).toBeGreaterThan(0)
    await expect.poll(async () => { await site.tick(); return (await db.prepare("SELECT count(*) n FROM recipient_steps WHERE transport_disposition='queued'").first()).n }, { timeout: 40000 }).toBe(0)
    expect(site.marketing().map(send => send.to)).toEqual([stays])

    // Only the person's own new confirmation opens the list again, and the old stop does not close it.
    await site.signup(back)
    expect((await status(back)).subscription.state).toBe('subscribed')
    expect(await take([{ ...said, email: back }], own.mark)).toMatchObject({ taken: 0, newer_yes: [{ email: back }] })
    expect((await status(back)).subscription.state).toBe('subscribed')
    // That yes was for Mango. The other tools still hear of the stop, also when nobody read the list in between.
    await site.optOut(stays)
    await site.signup(stays)
    expect((await status(stays)).subscription.state).toBe('subscribed')
    expect((await read()).stops.map(stop => stop.email)).toEqual(expect.arrayContaining([back, stays]))

    // Somebody who says it again later may have said yes to another tool in between. The later time is handed on.
    const again = { ...said, email: 'stranger@example.test', at: new Date().toISOString() }
    expect(await take([again])).toMatchObject({ taken: 1, already: 0 })
    expect((await read()).stops).toContainEqual(again)

    // One person can be held in another spelling, or under the address they moved from. A stop holds for all of them.
    const accented = 'leser@bücher.example', ascii = 'leser@xn--bcher-kva.example', [old, moved] = ['moved.old@example.test', 'moved.new@example.test'], then = Date.now() - day
    const hold = async (id: string, emails: string[]) => {
      await db.prepare("INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at) VALUES(?1,?2,'Held','subscribed','non-subscribed',?3,?3,?3)").bind(id, emails.at(-1), then).run()
      for (const email of emails) await db.prepare("INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at) VALUES(?1,?2,?3,'subscribed',?4,?4,?4)").bind(`${id}_${email}`, id, email, then).run()
    }
    await hold('accented', [accented])
    await hold('moved', [old, moved])
    const both = [{ ...said, email: ascii }, { ...said, email: old }], known = await read()
    expect(await take(both)).toMatchObject({ taken: 2, already: 0, newer_yes: [] })
    expect(await take([...both, { ...said, email: accented }, { ...said, email: moved }])).toMatchObject({ taken: 0 })
    for (const email of [accented, ascii, old, moved]) expect(await status(email)).toMatchObject({ subscription: { state: 'stopped' }, said_stop: { how_far: 'marketing_email', said_to: said.said_to } })
    expect((await db.prepare("SELECT count(*) n FROM contact_email_addresses WHERE contact_id IN ('accented','moved') AND channel_status<>'unsubscribed'").first()).n).toBe(0)
    const held = await read(known.mark)
    expect(held.stops.map(stop => stop.email).sort()).toEqual([ascii, moved, old].sort())
    expect(held.address_unknown).toBe(0)

    // An erased person stays erased and still gets nothing.
    const contact = async (email: string) => (await db.prepare('SELECT contact_id id FROM contact_email_addresses WHERE email=?').bind(email).first())?.id
    let { receipt } = await site.api('/api/contacts/' + await contact(elsewhere), 'DELETE')
    for (let page = 0; receipt.state === 'pending' && page < 500; page++) receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    expect(await take([said])).toMatchObject({ taken: 0, already: 1 })
    expect(await contact(elsewhere)).toBeUndefined()
    const after = await read()
    expect(after.address_unknown).toBe(1)
    expect(after.stops.map(stop => stop.email).sort()).toEqual([back, stays, leaves, 'never.met@example.test', spelled, 'stranger@example.test', ascii, old, moved].sort())

    // The old list of a new tool, a thousand at once.
    const many = Array.from({ length: 1000 }, (_, index) => ({ email: `old-${index}@example.test`, at: '2025-06-30', said_to: 'An old list' }))
    expect(await take(many)).toMatchObject({ taken: 1000 })
    expect(await take(many)).toMatchObject({ taken: 0, already: 1000 })
    const page = await read(), rest = await read(page.mark)
    expect([page.stops.length, page.more, rest.stops.length, rest.more]).toEqual([1000, true, 9, false])
    expect(await read(rest.mark)).toMatchObject({ stops: [], mark: rest.mark })
  })
}
