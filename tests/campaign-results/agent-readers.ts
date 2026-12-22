import { expect } from '@playwright/test'
import { commit, error, fresh, newsletter } from './agent-newsletter'

const read = 'subscribers:read', write = 'subscribers:write'

/** An agent finishes readers' letters, and the next issue follows every wish. */
export async function answerReaders() {
  const [mover, payer, never, twice, first, pauser, stays] = ['mover', 'payer', 'never', 'twice', 'first', 'pauser', 'stays'].map(name => name + '@example.test')
  await newsletter([mover, payer, never, twice, first, pauser, stays], async site => {
    const db = await site.database('DB')
    const status = (email: string) => site.tool('mango.subscribers.status', { email }, read)
    const act = async (name: string, args: Record<string, unknown>) => {
      await site.waitForHandoff()
      return site.tool('mango.subscribers.' + name, { how: 'email', ...args, ...fresh() }, write)
    }
    const contact = async (email: string) => (await db.prepare('SELECT contact_id id FROM contact_email_addresses WHERE email=?').bind(email).first())?.id
    const mails = () => site.edge.sends.length
    const press = async () => {
      const text = site.edge.sends.at(-1)!.body.content.find(part => part.type === 'text/plain').value
      return (await site.request(text.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0], { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })).text()
    }
    const words = 'My private sentence.'

    // An earlier grant gains nothing.
    expect(await site.status('mango.subscribers.status', { email: mover }, 'preferences:read reports:read')).toBe(403)
    expect(await site.status('mango.subscribers.stop_all', { email: mover, how: 'email', words, ...fresh() }, 'preferences:write subscribers:read')).toBe(403)
    expect(await status(stays)).toMatchObject({ on_list: true, subscription: { state: 'subscribed', permission: 'confirmed' }, said_stop: null, mail_failed: null, blocked: null,
      paid_access: { state: 'not_offered' }, last_issues: [], next_issue: { would_be_sent: true } })
    expect(await status('nobody@example.test')).toMatchObject({ on_list: false, said_stop: null })

    // A paying reader moves. The reader, not the address, holds the plan.
    const payerId = await contact(payer)
    await db.prepare(`INSERT INTO paid_subscriptions(subscription_id,customer_id,contact_id,state,stripe_status,state_event_id,state_at,created_at,updated_at)
      VALUES('sub_test','cus_test',?1,'active','active','evt_test',?2,?2,?2)`).bind(payerId, Date.now()).run()
    await act('set_preferences', { email: payer, words, at_most_every_days: 7 })
    const sent = mails(), move = { old_email: payer, new_email: 'payer.new@example.test', words }
    expect(await act('move_address', { ...move, written_from: payer })).toMatchObject({ status: 'confirmation_sent', moved: false })
    expect(await act('move_address', { ...move, written_from: payer })).toMatchObject({ status: 'waiting_for_reader' })
    expect(mails()).toBe(sent + 1)
    expect(site.edge.sends.at(-1)!.to).toBe('payer.new@example.test')
    expect(await status(payer)).toMatchObject({ subscription: { state: 'subscribed' }, address_change: { state: 'waiting_for_reader' } })
    await press()
    expect(await contact('payer.new@example.test')).toBe(payerId)
    expect(await status('payer.new@example.test')).toMatchObject({ subscription: { state: 'subscribed', permission: 'confirmed' }, paid_access: { state: 'active' }, choices: { at_most_every_days: 7 } })
    expect(await status(payer)).toMatchObject({ subscription: { state: 'moved_to_another_address' } })
    expect((await site.tool('mango.audiences.list', { audience_id: 'newsletter' }, 'campaigns:read')).preview.eligible_count).toBe(7)

    // Nothing shows that the old address wrote, so the owner decides and nothing is mailed.
    const before = mails(), claim = { old_email: mover, new_email: 'stranger@example.test', written_from: 'stranger@example.test', words }
    const asked = await act('move_address', claim)
    expect(asked).toMatchObject({ status: 'waiting_for_owner', moved: false })
    const page = await site.api('/api/contacts/' + asked.contact_url.split('/').at(-1))
    expect(page.addressChange).toMatchObject({ from: mover, to: 'stranger@example.test', reason: 'old-address-not-proven' })
    expect(await site.api('/api/contacts/address-changes/' + page.addressChange.id, 'POST', { allow: false })).toMatchObject({ outcome: 'refused_by_owner' })
    expect(await act('move_address', claim)).toMatchObject({ status: 'refused_by_owner' })
    expect(mails()).toBe(before)

    // Both addresses are on the list. The owner's yes joins them once.
    const both = await act('move_address', { old_email: twice, new_email: first, written_from: twice, words })
    expect(both.status).toBe('waiting_for_owner')
    const [survivor, { addressChange }] = [await contact(twice), await site.api('/api/contacts/' + both.contact_url.split('/').at(-1))]
    expect(await site.api('/api/contacts/address-changes/' + addressChange.id, 'POST', { allow: true })).toMatchObject({ outcome: 'moved' })
    expect(await contact(first)).toBe(survivor)

    // Never again, for a reader and for a stranger. Both stay apart from "never agreed".
    for (const email of [never, 'unknown@example.test']) expect(await act('stop_all', { email, words })).toMatchObject({ status: 'stopped', how_far: 'everything', words_kept: email === never })
    const since = new Date(Date.now() - 3600000).toISOString()
    const stops = await site.tool('mango.subscribers.stops', { emails: [never, 'nobody@example.test', stays], since }, read)
    expect(stops.answers).toMatchObject([{ position: 1, stop: { how_far: 'everything' } }, { position: 2, stop: null }, { position: 3, stop: null }])
    expect(stops.others).toHaveLength(1)
    expect(await status(never)).toMatchObject({ subscription: { state: 'stopped' }, said_stop: { how_far: 'everything' } })
    expect(await act('stop_all', { email: stays, words, asked_at: '2020-01-01T00:00:00Z' })).toMatchObject({ status: 'newer_permission_kept' })
    expect((await status(stays)).subscription.state).toBe('subscribed')
    // The stop follows the person to a new address, and nobody mails it.
    const quiet = mails()
    expect(await act('move_address', { old_email: never, new_email: 'never.new@example.test', written_from: never, words })).toMatchObject({ status: 'stop_kept' })
    expect(await act('signup', { email: 'never.new@example.test', words, came_from: 'support inbox' })).toMatchObject({ status: 'said_stop', subscribed: false, signup_page: 'blocked' })
    expect(mails()).toBe(quiet)

    // A sign-up starts with the ordinary confirmation.
    const signup = { email: 'joins@example.test', words, came_from: 'reply to an issue' }
    expect(await act('signup', signup)).toMatchObject({ status: 'confirmation_sent', subscribed: false })
    expect(await act('signup', signup)).toMatchObject({ status: 'confirmation_already_sent' })
    expect(mails()).toBe(quiet + 1)
    expect((await status('joins@example.test')).subscription.state).toBe('waiting_for_confirmation')
    await press()
    expect(await act('signup', signup)).toMatchObject({ status: 'already_subscribed', subscribed: true })

    // Less mail at the reader's word. More mail only from that very address.
    expect(await act('set_preferences', { email: pauser, words, pause_days: 30 })).toMatchObject({ status: 'saved', changed: true })
    expect((await status(pauser)).next_issue).toMatchObject({ would_be_sent: false, reason: 'paused-by-recipient' })
    expect(await act('set_preferences', { email: pauser, words, pause_days: 0 })).toMatchObject({ status: 'needs_the_readers_own_message', changed: false })
    expect(error(await site.call('mango.subscribers.set_preferences', { email: pauser, how: 'email', words, subscribe: true, ...fresh() }, write))).toBe('undeclared_arguments')

    const draft = await site.draft({ audience_id: 'newsletter' })
    const answer = await site.send(commit(draft))
    expect(error(answer)).toBeUndefined()
    await expect.poll(async () => { await site.tick(); return (await site.report(draft.campaign_id)).results?.queued }, { timeout: 40000 }).toBe(0)
    expect(site.marketing().map(send => send.to).sort()).toEqual([first, 'joins@example.test', mover, 'payer.new@example.test', stays].sort())
    expect((await status(stays)).last_issues).toMatchObject([{ outcome: 'sent_delivery_unknown' }])
    expect((await status(pauser)).last_issues).toMatchObject([{ outcome: 'not_for_this_reader' }])

    // Erasing a reader takes the words and both addresses along. The stop stays.
    // So does a request about them that still waits for approval. One about somebody else stays.
    await site.policy([{ id: 'sign', class: 'external', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }, { id: 'all', class: '*', do: 'autonomous' }])
    for (const email of [never, 'later@example.test']) expect((await site.call('mango.subscribers.signup', { ...signup, how: 'email', email, ...fresh() }, write)).result.resultType).toBe('input_required')
    const held = async (email: string) => (await db.prepare('SELECT count(*) n FROM agent_door_approvals WHERE instr(saved,?)>0').bind(email).first()).n
    expect(await held(never)).toBe(1)
    const id = await contact(never)
    let { receipt } = await site.api('/api/contacts/' + id, 'DELETE')
    for (let page = 0; receipt.state === 'pending' && page < 500; page++) receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    expect(await contact(never)).toBeUndefined()
    for (const [table, column] of [['contact_history', 'detail'], ['reader_address_changes', 'from_email']])
      expect((await db.prepare(`SELECT count(*) n FROM ${table} WHERE instr(${column},?)>0 OR instr(${table === 'contact_history' ? 'contact_id' : 'to_email'},?)>0`).bind(never, id).first()).n).toBe(0)
    expect([await held(never), await held('later@example.test')]).toEqual([0, 1])
    expect((await site.tool('mango.subscribers.stops', { emails: [never] }, read)).answers[0].stop.how_far).toBe('everything')
  })
}
