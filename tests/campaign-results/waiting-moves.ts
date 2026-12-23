import { expect } from '@playwright/test'
import { commit, error, fresh, newsletter } from './agent-newsletter'

/** Readers change address while their approved copy waits. It follows the person once, or it stays out. */
export async function followMovedReaders() {
  const names = ['plain', 'joined', 'kept', 'late', 'served', 'stopped', 'tried', 'bounced', 'complained', 'stays']
  const at = (name: string) => name + '@example.test', next = (name: string) => name + '.new@example.test'
  await newsletter(names.map(at), async site => {
    const db = await site.database('DB'), words = 'I have a new address.'
    const act = async (name: string, args: Record<string, unknown>) => {
      await site.waitForHandoff()
      return site.tool('mango.subscribers.' + name, { how: 'email', words, ...args, ...fresh() }, 'subscribers:read subscribers:write')
    }
    const status = (email: string) => site.tool('mango.subscribers.status', { email }, 'subscribers:read')
    const post = (url: string, body: string) => site.request(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body })
    const row = async (name: string) => db.prepare(`SELECT r.destination,r.transport_disposition state,r.skip_reason reason,r.attempt_count attempts
      FROM recipient_steps r WHERE r.idempotency_key LIKE '%:'||?`).bind(ids[name]).first()
    const ids: Record<string, string> = {}
    for (const name of names) ids[name] = (await db.prepare('SELECT id FROM contacts WHERE email=?').bind(at(name)).first()).id

    const alone = ['plain', 'stopped', 'tried', 'bounced', 'complained'], links = new Map<string, string>()
    for (const name of alone) {
      expect(await act('move_address', { old_email: at(name), new_email: next(name), written_from: at(name) })).toMatchObject({ status: 'confirmation_accepted' })
      const text = site.edge.sends.findLast(send => send.to === next(name))!.body.content.find(part => part.type === 'text/plain').value
      links.set(name, text.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0])
    }
    const asked: string[] = []
    for (const [from, to] of [['joined', 'kept'], ['late', 'served']]) {
      const { status: state, contact_url } = await act('move_address', { old_email: at(from), new_email: at(to), written_from: at(from) })
      expect(state).toBe('waiting_for_owner')
      asked.push((await site.api('/api/contacts/' + contact_url.split('/').at(-1))).addressChange.id)
    }

    await db.prepare("UPDATE contacts SET display_name='Ada Plain' WHERE id=?").bind(ids.plain).run()
    const draft = await site.draft({ audience_id: 'newsletter', body_html: '<p>Hello {{displayName | fallback:"Reader"}}.</p>' })
    site.queues.hold()
    expect(error(await site.send(commit(draft)))).toBeUndefined()
    expect(await row('plain')).toMatchObject({ destination: at('plain'), state: 'queued' })
    for (const name of alone) expect((await post(links.get(name)!, 'confirm=true')).status).toBe(200)
    // One of two joined records got its copy before the owner joined them, long enough ago for the pace to allow another email.
    await db.prepare("UPDATE recipient_steps SET transport_disposition='accepted',provider='sendgrid',provider_accepted_at=?1,handed_off_at=?1,handoff_started_at=?1,attempt_count=1 WHERE destination=?2")
      .bind(Date.now() - 2 * 86400000, at('served')).run()
    for (const id of asked) expect(await site.api('/api/contacts/address-changes/' + id, 'POST', { allow: true })).toMatchObject({ outcome: 'moved' })
    expect(await act('stop_all', { email: at('stopped') })).toMatchObject({ status: 'stopped' })
    const first = (name: string) => site.edge.sends.find(send => send.to === at(name))
    await site.notify(first('complained'), ['spamreport'])
    await site.notify(first('bounced'), ['bounce'], { type: 'bounce', reason: '550 no such user' })
    // The late failure at the old address stops no mail to the new one. It alone is enough to leave this copy out.
    expect(await db.prepare('SELECT email,email_status state FROM contacts WHERE id=?').bind(ids.bounced).first()).toEqual({ email: next('bounced'), state: 'subscribed' })
    // A first try whose end is not on record.
    await db.prepare('UPDATE recipient_steps SET attempt_count=1,first_attempt_at=? WHERE destination=?').bind(Date.now(), at('tried')).run()

    site.queues.release()
    await expect.poll(async () => { await site.tick(); return (await site.report(draft.campaign_id)).results?.queued }, { timeout: 60000 }).toBe(0)
    expect(site.marketing().map(send => send.to).sort()).toEqual([at('kept'), next('plain'), at('stays')].sort())
    expect(await row('plain')).toMatchObject({ destination: next('plain'), state: 'accepted', attempts: 1 })
    expect(await row('joined')).toMatchObject({ destination: at('kept'), state: 'accepted' })
    expect(await row('kept')).toMatchObject({ state: 'skipped', reason: 'contact-merged' })
    for (const name of ['late', 'tried', 'bounced']) expect(await row(name)).toMatchObject({ destination: at(name), state: 'skipped', reason: 'destination-changed' })
    for (const name of ['stopped', 'complained']) expect(await row(name)).toMatchObject({ destination: at(name), state: 'skipped' })
    // Nobody was added: one row for each reader the approval named.
    expect((await db.prepare('SELECT count(*) n FROM recipient_steps WHERE revision_id=?').bind(draft.revision_id).first()).n).toBe(names.length)
    expect(await status(next('plain'))).toMatchObject({ last_issues: [{ outcome: 'accepted_delivery_unknown' }] })
    expect(await status(next('tried'))).toMatchObject({ last_issues: [{ outcome: 'not_sent', reason: 'destination-changed' }], next_issue: { would_be_sent: true } })

    // The message is written for the new address, and its link stops this very reader.
    const copy = site.marketing().find(send => send.to === next('plain'))!
    expect(JSON.stringify(copy.body)).toContain('Hello Ada Plain')
    expect(JSON.stringify(copy.body)).not.toContain(at('plain'))
    const leave = copy.body.headers['List-Unsubscribe'].match(/<(https:[^>]+)>/)[1]
    expect((await post(leave, 'List-Unsubscribe=One-Click')).ok).toBe(true)
    for (const email of [at('plain'), next('plain')]) expect((await status(email)).said_stop).not.toBeNull()
    expect((await status(at('stays'))).said_stop).toBeNull()
  })
}
