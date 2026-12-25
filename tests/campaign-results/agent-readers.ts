import { expect } from '@playwright/test'
import { commit, error, fresh, newsletter, sendTime } from './agent-newsletter'
import { linksDuringErasure } from './links-during-erasure'

const read = 'subscribers:read', write = 'subscribers:read subscribers:write'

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
    expect(await act('move_address', { ...move, written_from: payer })).toMatchObject({ status: 'confirmation_accepted', moved: false })
    expect(await act('move_address', { ...move, written_from: payer })).toMatchObject({ status: 'waiting_for_reader' })
    expect(mails()).toBe(sent + 1)
    expect(site.edge.sends.at(-1)!.to).toBe('payer.new@example.test')
    expect(site.edge.sends.at(-1)!.body.subject).toMatch(/^Confirm your new address for /)
    expect(JSON.stringify(site.edge.sends.at(-1)!.body.content)).toContain('to this address from now on')
    expect(JSON.stringify(site.edge.sends.at(-1)!.body)).not.toContain(payer)
    expect(await status(payer)).toMatchObject({ subscription: { state: 'subscribed' }, address_change: { state: 'waiting_for_reader' } })
    await press()
    expect(await contact('payer.new@example.test')).toBe(payerId)
    expect(await status('payer.new@example.test')).toMatchObject({ subscription: { state: 'subscribed', permission: 'confirmed' }, paid_access: { state: 'active' }, choices: { at_most_every_days: 7 } })
    expect(await status(payer)).toMatchObject({ subscription: { state: 'moved_to_another_address' },
      next_issue: { would_be_sent: false, reason: 'moved-to-another-address' } })
    expect((await site.tool('mango.audiences.list', { audience_id: 'newsletter' }, 'campaigns:read')).preview.eligible_count).toBe(7)
    // The move spent one of its mailbox's three confirmations a day, which addresses with a +tag share.
    const tagged = async (tag: string) => (await act('signup', { email: `payer.new+${tag}@example.test`, words, came_from: 'support inbox' })).status
    expect([await tagged('one'), await tagged('two'), await tagged('three')]).toEqual(['confirmation_accepted', 'confirmation_accepted', 'too_many_confirmations'])

    // An issue to paying readers leaves out a plan that ended, and the answer says that the topic itself is still on.
    await db.prepare(`INSERT INTO paid_tier(id,paid_topic,free_topic,price_id,automatic_tax,updated_by,updated_at) VALUES(1,'newsletter','notes','price_test',1,'owner',?)`).bind(Date.now()).run()
    const members = await site.draft({ audience_id: 'newsletter' })
    await site.api('/api/campaign-revisions/' + members.revision_id, 'PATCH', { inclusionRuleJson: JSON.stringify({ version: 1, operator: 'all',
      predicates: [{ sourceType: 'contact', field: 'paidMember', channel: 'email', comparator: 'eq', value: true }] }) })
    const payers = async () => (await site.api(`/api/campaigns/${members.campaign_id}/checks`, 'POST', { revisionId: members.revision_id })).eligibleCount
    const plan = (state: string, stripe: string) => db.prepare('UPDATE paid_subscriptions SET state=?,stripe_status=?').bind(state, stripe).run()
    expect(await payers()).toBe(1)
    expect((await status('payer.new@example.test')).paid_access.says).toBe('Paid access is on.')
    await plan('canceled', 'canceled')
    expect(await payers()).toBe(0)
    const ended = await status('payer.new@example.test')
    expect(ended).toMatchObject({ paid_access: { state: 'ended' }, choices: { topics: [{ topic: 'newsletter', on: true }] } })
    expect(ended.paid_access.says).toBe('The paid plan has ended. The paid topic “newsletter” is still on for this reader. mango.subscribers.set_preferences turns it off.')
    await plan('payment-failed', 'past_due')
    expect(await payers()).toBe(0)

    // Nothing shows that the old address wrote, so the owner decides and nothing is mailed.
    const before = mails(), claim = { old_email: mover, new_email: 'stranger@example.test', written_from: 'stranger@example.test', words }
    const asked = await act('move_address', claim)
    expect(asked).toMatchObject({ status: 'waiting_for_owner', moved: false })
    const page = await site.api('/api/contacts/' + asked.contact_url.split('/').at(-1))
    expect(page.addressChange).toMatchObject({ from: mover, to: 'stranger@example.test', reason: 'old-address-not-proven' })
    expect(await site.api('/api/contacts/address-changes/' + page.addressChange.id, 'POST', { allow: false })).toMatchObject({ outcome: 'refused_by_owner' })
    expect(await act('move_address', claim)).toMatchObject({ status: 'refused_by_owner' })
    // A change made in another tool has no message. The reader's page asks the owner, and no approval asks before it.
    const everything = { id: 'all', class: '*', do: 'autonomous' }
    await site.policy([everything, { id: 'ask', class: 'external', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    expect(await act('move_address', { old_email: stays, new_email: 'stays.new@example.test', words })).toMatchObject({ status: 'waiting_for_owner', moved: false })
    await site.policy([everything, { id: 'customer-sends', class: 'external', do: 'autonomous' }])
    expect(mails()).toBe(before)

    // Both addresses are on the list. The owner's yes joins them once.
    const both = await act('move_address', { old_email: twice, new_email: first, written_from: twice, words })
    expect(both.status).toBe('waiting_for_owner')
    const [survivor, { addressChange }] = [await contact(twice), await site.api('/api/contacts/' + both.contact_url.split('/').at(-1))]
    expect(await site.api('/api/contacts/address-changes/' + addressChange.id, 'POST', { allow: true })).toMatchObject({ outcome: 'moved' })
    expect(await contact(first)).toBe(survivor)

    // Never again, for a reader and for a stranger. Both stay apart from "never agreed". A mail program writes the address in brackets.
    for (const email of [never, 'unknown@example.test']) expect(await act('stop_all', { email: `<${email}>`, words })).toMatchObject({ status: 'stopped', how_far: 'everything', words_kept: email === never })
    const since = new Date(Date.now() - 3600000).toISOString()
    const stops = await site.tool('mango.subscribers.stops', { emails: [never, 'nobody@example.test', stays], since }, read)
    expect(stops.answers).toMatchObject([{ position: 1, stop: { how_far: 'everything' } }, { position: 2, stop: null }, { position: 3, stop: null }])
    expect(stops.others).toHaveLength(1)
    // Status shows the stop and the reader's own page first, so nobody is asked to approve a sign-up that cannot work.
    expect(await status(never)).toMatchObject({ subscription: { state: 'stopped' }, said_stop: { how_far: 'everything' }, signup_url: expect.stringMatching(/\/subscribe$/), signup_page: 'blocked' })
    expect(await status(stays)).not.toHaveProperty('signup_url')
    const leave = (email: string) => site.tool('mango.subscribers.unsubscribe', { email, reason: 'email', ...fresh() }, 'preferences:write')
    const [left, absent] = [await leave(never), await leave('absent@example.test')]
    expect(left).toEqual(absent)
    expect(absent.note).toContain('This does not say whether the address was on the list. Do not tell the reader it was; mango.subscribers.status can tell you.')
    expect(await act('stop_all', { email: stays, words, asked_at: '2020-01-01T00:00:00Z' })).toMatchObject({ status: 'newer_permission_kept' })
    expect((await status(stays)).subscription.state).toBe('subscribed')
    // An earlier import can have saved the brackets with the address. The plain one still finds that reader.
    const saved = '<bracketed@example.test>', then = Date.now() - 86400000
    await db.prepare("INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at) VALUES('bracketed',?1,'Bracketed','subscribed','non-subscribed',?2,?2,?2)").bind(saved, then).run()
    await db.prepare("INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at) VALUES('bracketed_email','bracketed',?1,'subscribed',?2,?2,?2)").bind(saved, then).run()
    expect(await act('stop_all', { email: 'bracketed@example.test', words })).toMatchObject({ status: 'stopped', words_kept: true })
    expect(await status('bracketed@example.test')).toMatchObject({ subscription: { state: 'stopped' }, said_stop: { how_far: 'everything' } })
    // The stop follows the person to a new address, and nobody mails it.
    const quiet = mails()
    expect(await act('move_address', { old_email: never, new_email: 'never.new@example.test', written_from: never, words })).toMatchObject({ status: 'stop_kept' })
    expect(await act('signup', { email: 'never.new@example.test', words, came_from: 'support inbox' })).toMatchObject({ status: 'said_stop', subscribed: false, signup_page: 'blocked' })
    expect(mails()).toBe(quiet)

    // A sign-up starts with the ordinary confirmation.
    const signup = { email: 'joins@example.test', words, came_from: 'reply to an issue' }
    expect(await act('signup', signup)).toMatchObject({ status: 'confirmation_accepted', subscribed: false })
    expect(await act('signup', signup)).toMatchObject({ status: 'confirmation_already_accepted' })
    expect(mails()).toBe(quiet + 1)
    expect((await status('joins@example.test')).subscription.state).toBe('waiting_for_confirmation')
    await press()
    expect(await act('signup', signup)).toMatchObject({ status: 'already_subscribed', subscribed: true })

    // Less mail at the reader's word. More mail only from that very address.
    // A pause can end on a day, read on the newsletter's clock (Australia/Brisbane, UTC+10), without anybody's help.
    const day = (days: number) => sendTime(Date.now() + days * 86400000).slice(0, 10), back = day(22)
    for (const wrong of [{ pause_until: back, pause_days: 30 }, { pause_until: day(0) }, { pause_until: day(92) }, { pause_until: '2027-02-30' }])
      expect(error(await site.call('mango.subscribers.set_preferences', { email: pauser, how: 'email', words, ...wrong, ...fresh() }, write))).toBe('invalid_arguments')
    expect((await status(pauser)).choices).toMatchObject({ paused_until: null, offered: { pause_until: { latest: day(90), time_zone: 'Australia/Brisbane' } } })
    const resumes = new Date(back + 'T00:00:00+10:00').toISOString(), dated = await act('set_preferences', { email: pauser, words, pause_until: back })
    expect(dated).toMatchObject({ status: 'saved', paused_until: resumes })
    expect(dated.note).toContain(`The pause ends at ${resumes} (${back}T00:00 Australia/Brisbane).`)
    expect((await status(pauser)).next_issue).toMatchObject({ would_be_sent: false, reason: 'paused-by-recipient', until: resumes })
    expect((await site.api('/api/contacts/' + await contact(pauser))).timeline).toContainEqual(expect.objectContaining({ kind: 'subscriber-preferences', source: 'Reader request',
      detail: `Confirmed marketing preferences. Marketing paused until ${back} 00:00 (Australia/Brisbane)` }))
    expect(await act('set_preferences', { email: pauser, words, pause_days: 30 })).toMatchObject({ status: 'saved', changed: true })
    expect((await status(pauser)).next_issue).toMatchObject({ would_be_sent: false, reason: 'paused-by-recipient' })
    expect(await act('set_preferences', { email: pauser, words, pause_days: 0 })).toMatchObject({ status: 'needs_the_readers_own_message', changed: false })
    expect(error(await site.call('mango.subscribers.set_preferences', { email: pauser, how: 'email', words, subscribe: true, ...fresh() }, write))).toBe('undeclared_arguments')

    const draft = await site.draft({ audience_id: 'newsletter', tracking_enabled: true, body_html: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>' })
    // One reader's move completes while their copy waits. It follows them, once.
    expect(await act('move_address', { old_email: mover, new_email: 'mover.new@example.test', written_from: mover, words })).toMatchObject({ status: 'confirmation_accepted' })
    site.queues.hold()
    const answer = await site.send(commit(draft))
    expect(error(answer)).toBeUndefined()
    await press()
    site.queues.release()
    await expect.poll(async () => { await site.tick(); return (await site.report(draft.campaign_id)).results?.queued }, { timeout: 40000 }).toBe(0)
    expect(site.marketing().map(send => send.to).sort()).toEqual([first, 'joins@example.test', 'mover.new@example.test', 'payer.new@example.test', stays].sort())
    expect(await status('mover.new@example.test')).toMatchObject({ last_issues: [{ outcome: 'accepted_delivery_unknown' }] })
    expect((await status(stays)).last_issues).toMatchObject([{ outcome: 'accepted_delivery_unknown' }])
    expect((await status(pauser)).last_issues).toMatchObject([{ outcome: 'not_for_this_reader', says: 'The reader had paused all mail when this issue went out.' }])

    // Erasing a reader takes the words and both addresses along. The stop stays.
    // So does a request about them that still waits for approval. One about somebody else stays.
    await site.policy([{ id: 'sign', class: 'external', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }, { id: 'all', class: '*', do: 'autonomous' }])
    for (const email of [never, 'later@example.test']) {
      const { result } = await site.call('mango.subscribers.signup', { ...signup, how: 'email', email, ...fresh() }, write)
      expect(result.resultType).toBe('input_required')
      const { approval } = await site.person('/agents/api/approvals/' + result._meta['com.runeditrun/approval'].id)
      expect(approval.summary).toMatchObject({ target: { email }, items: expect.arrayContaining(['Came from: reply to an issue']) })
      expect(JSON.stringify(approval)).not.toContain(words)
    }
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
    await linksDuringErasure(site, { email: first, id: (await contact(first))! }, { email: stays, id: (await contact(stays))! })
  })
}
