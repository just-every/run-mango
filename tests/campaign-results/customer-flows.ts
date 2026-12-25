import { expect } from '@playwright/test'
import { fresh, newsletter } from './agent-newsletter'
import { agentInstallation } from './agent-installation.mjs'
import { providerEdge } from '../go-live/edge'
import { eventSigner } from '../go-live/sendgrid-events'
import { enable, followLetter, ownerBrowser } from './welcome'

const hour = 3600000, day = 24 * hour
const automatic = { id: 'all', class: '*', do: 'autonomous' }
const sign = { id: 'sign', class: 'money', do: 'approval', approver: ['sponsor'], wait: 'P30D' }
const reasons = '/api/settings/customer-reasons'
const limits = { maxContacts: 50, dailyAttempts: 200, usdCentsPerAttempt: 1, allowClicks: false }
const mail = (subject: string, delay_hours: number) => ({ subject, preheader: 'A short note', html: `<p>${subject} for {{displayName | fallback: there}}.</p>`, delay_hours })

/** One invented company: its owner, its billing or booking system, and an agent that only uses the door. */
async function company(site) {
  const { token } = await site.api('/api/settings/integrations', 'POST', { name: 'Records', scopes: ['contacts:read', 'contacts:write', 'events:write'] })
  const system = async (method: string, path: string, body: unknown) => {
    const response = await site.request(site.origin + '/api/integrations/v1' + path, { method, body: JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.61' } })
    expect(response.status, path).toBeLessThan(300)
    return response.json()
  }
  const people = new Map<string, string>(), db = await site.database('DB')
  const report = (revision_id: string) => site.tool('mango.flows.report', { revision_id }, 'flows:read')
  const preview = (revision_id: string, extra = {}) => site.tool('mango.flows.preview', { revision_id, max_contacts: 20, tracking_enabled: false, ...extra }, 'flows:read')
  const customer = async (name: string, fields?: Record<string, unknown>) => {
    const { contact } = await system('PUT', '/contacts', { email: name + '@example.test', displayName: name, segmentName: 'Customers', ...(fields ? { fields } : {}) })
    people.set(name, contact.id)
    return contact.id
  }
  return {
    people, report, preview, db, customer, system,
    event: (name: string, person: string, at: number, key = crypto.randomUUID()) =>
      system('POST', '/events', { name, contactId: people.get(person), idempotencyKey: key, occurredAt: new Date(at).toISOString() }),
    draft: args => site.tool('mango.flows.draft', { ...args, ...fresh() }, 'flows:write'),
    async activate(revision_id: string) {
      const checked = await preview(revision_id)
      expect(checked.blockers).toEqual([])
      const answer = await site.call('mango.flows.activate', { ...checked.activation, ...fresh() }, 'flows:activate')
      expect(answer.result?.structuredContent, JSON.stringify(answer.result ?? answer.body)).toMatchObject({ activated: true })
      return checked
    },
    suppress: (name: string) => system('POST', '/suppressions', { email: name + '@example.test', reason: 'Asked by phone', idempotencyKey: crypto.randomUUID() }),
    sent: (subject: string) => site.marketing().filter(send => send.body.subject === subject).map(send => send.to.split('@')[0]).sort(),
    async settle(revision_id: string) {
      await site.tick()
      await expect.poll(async () => (await report(revision_id)).steps.map(step => step.queued + step.handoff_unknown), { timeout: 20000 }).toEqual([0, 0])
    },
    /** Moves only stored synthetic times back. Every decision stays native. */
    async pass(ms: number) {
      for (const statement of [
        db.prepare(`UPDATE recipient_steps SET scheduled_at=scheduled_at-?1,next_attempt_at=next_attempt_at-?1,send_by_at=send_by_at-?1,
          handed_off_at=handed_off_at-?1,provider_accepted_at=provider_accepted_at-?1,delivered_at=delivered_at-?1`).bind(ms),
        db.prepare('UPDATE campaign_revision_candidates SET matched_at=matched_at-?').bind(ms),
        db.prepare('UPDATE source_activities SET occurred_at=occurred_at-?').bind(ms),
        db.prepare('UPDATE customer_flow_runs SET started_at=started_at-?').bind(ms),
      ]) await statement.run()
    },
  }
}

const trialReason = { words: 'They opened an account and agreed to our terms, which say we email about the account.', covers: 'People who started a trial or paid',
  shown: 'You get this because you had an account with Fernlight.', kind: 'marketing', triggers: ['trial.started', 'subscription.canceled'], limits }

/** A software company writes in the last days of a trial and wins back a cancelled customer once. */
export async function trialAndWinBack(page) {
  await newsletter([], async site => {
    const at = await company(site)
    // The agent has never seen this tool. It learns what exists and what is missing.
    const options = await site.tool('mango.flows.options', {}, 'flows:read')
    expect(options).toMatchObject({ reasons: [], flows: [] })
    expect(options.next).toContain('Ask the owner to record one')
    const refused = await site.call('mango.flows.draft', { name: 'Wrong', trigger: 'cart.abandoned', goal_event: 'subscription.created', messages: [mail('Hello', 0)], ...fresh() }, 'flows:write')
    expect(JSON.stringify(refused.result)).toMatch(/not a supported trigger.*trial\.started, trial\.ending, job\.completed, subscription\.canceled/)
    // The owner records the reason once, in their own words.
    const { id: reason_id } = await site.api(reasons, 'POST', trialReason)
    const trial = await at.draft({ name: 'Last days of the trial', trigger: 'trial.started', goal_event: 'subscription.created', reason_id,
      messages: [mail('Three days left', 11 * 24), mail('Last day', 48)] })
    expect(trial).toMatchObject({ starts_on: 'trial.started', reason_id, hours_after_trigger: [264, 312] })

    const names = ['ada', 'bea', 'cleo', 'dora', 'eli', 'finn', 'gus']
    for (const name of names) await at.customer(name)
    await at.suppress('cleo')
    await site.optOut('dora@example.test')
    // An import of old trials, one purchase and one trial still in its first week.
    const began = Date.now() - 11 * day
    for (const [name, when] of [['ada', began + 4000], ['bea', began + 4000], ['cleo', began + 4000], ['dora', began + 4000],
      ['eli', began + 4000], ['finn', began - 200 * day], ['gus', began + 6 * day]] as const) await at.event('trial.started', name, when)
    await at.event('subscription.created', 'eli', Date.now() - day)
    const checked = await at.preview(trial.revision_id, { include_people: true })
    expect(checked.who).toMatchObject({ named_by_trigger: 7, would_get_it: 3,
      would_not: { suppressed: 1, 'opted-out': 1, 'goal-already-recorded': 1, 'due-before-activation': 1 } })
    expect(Object.values(checked.who.first_messages_by_day)).toEqual([2, 1])
    expect(checked.who.people.find(person => person.contact_id === at.people.get('cleo'))).toMatchObject({ gets_it: false, why_not: 'suppressed' })
    expect(checked.reason).toMatchObject({ reason_id, kind: 'marketing', words: trialReason.words })
    expect(checked.messages[0].text).toContain(trialReason.shown)
    await at.activate(trial.revision_id)
    // Its message is no newsletter issue, so its people are never counted as the whole newsletter list.
    const campaign_id = await at.db.prepare('SELECT v.campaign_id id FROM customer_flow_nodes n JOIN campaign_revisions v ON v.id=n.revision_id WHERE n.position=1').first('id')
    const counted = await site.call('mango.switchon.record', { ref: 'trial', campaign_id, send_at: new Date().toISOString(), ...fresh() }, 'campaigns:write')
    expect(JSON.stringify(counted.result)).toContain('This is a customer flow message')
    await expect.poll(() => Date.now()).toBeGreaterThan(began + 11 * day + 4000)
    await at.settle(trial.revision_id)
    expect(at.sent('Three days left')).toEqual(['ada', 'bea'])
    await ownerBrowser(page, site)
    await followLetter(page, site, 'Last days of the trial · 1', { kind: 'Customer flow', who: 'Only to customers it starts for', stop: 'Reasons to write to customers' })
    await page.goto('about:blank')
    // The same event told again, and one reported days late. Neither writes.
    await at.event('trial.started', 'ada', began + 65000)
    await at.customer('hal')
    await at.event('trial.started', 'hal', began - 3 * day)
    await site.tick()
    await at.settle(trial.revision_id)
    expect(at.sent('Three days left')).toEqual(['ada', 'bea'])
    // Two days on, one has bought.
    await at.pass(2 * day)
    await at.event('subscription.created', 'ada', Date.now() - 1000)
    await at.settle(trial.revision_id)
    expect(at.sent('Last day')).toEqual(['bea'])
    expect((await at.report(trial.revision_id)).exits).toEqual([{ position: 2, reason: 'goal-recorded', people: 1 }])

    // Winning back a cancelled customer: the same reason, a new flow.
    const back = await at.draft({ name: 'Win back', trigger: 'subscription.canceled', goal_event: 'subscription.created', reason_id,
      messages: [mail('Sorry to see you go', 0), mail('Come back', 48)] })
    await at.activate(back.revision_id)
    const leaving = ['ivy', 'jon', 'kai', 'lou', 'mia']
    for (const name of leaving) await at.customer(name)
    await at.suppress('kai')
    const left = Date.now()
    for (const name of leaving) await at.event('subscription.canceled', name, left)
    await at.settle(back.revision_id)
    await at.event('subscription.canceled', 'ivy', left - day)
    await at.settle(back.revision_id)
    expect(at.sent('Sorry to see you go')).toEqual(['ivy', 'jon', 'lou', 'mia'])
    // Two of them turn out to be one person, who gets the rest once.
    await site.api('/api/contacts/merge', 'POST', { survivorContactId: at.people.get('lou'), mergedContactId: at.people.get('mia') })
    const [first] = site.marketing().slice(-1)
    expect(first.body.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click')
    await at.pass(2 * day)
    await at.event('email.replied', 'ivy', Date.now() - 1000)
    await site.optOut('jon@example.test')
    await at.settle(back.revision_id)
    expect(at.sent('Come back')).toHaveLength(1)
    expect(['lou', 'mia']).toContain(at.sent('Come back')[0])
    expect((await at.report(back.revision_id)).exits).toEqual(expect.arrayContaining([
      { position: 2, reason: 'replied', people: 1 }, { position: 2, reason: 'opted-out', people: 1 }]))
    // Nobody joined the newsletter, and every send leads back to the owner's words.
    expect(await at.db.prepare("SELECT (SELECT count(*) FROM consent_evidence) consent,(SELECT count(*) FROM contacts WHERE email_status='subscribed') subscribed").first()).toEqual({ consent: 0, subscribed: 0 })
    expect((await at.db.prepare(`SELECT DISTINCT c.words FROM recipient_steps r LEFT JOIN customer_flow_nodes n ON n.revision_id=r.revision_id
      LEFT JOIN customer_flow_runs w ON w.revision_id=n.flow_id LEFT JOIN customer_reasons c ON c.id=w.reason_id WHERE r.handed_off_at IS NOT NULL`).all()).results).toEqual([{ words: trialReason.words }])
  })
}

/** A local service sends a yearly reminder that Pause, Stop, a booking and an opt-out hold. */
export async function yearlyReminder() {
  await newsletter([], async site => {
    const at = await company(site)
    await site.api('/api/settings/properties', 'POST', { key: 'last_service', label: 'Last service', type: 'date', options: [] })
    const words = { words: 'We serviced their boiler and it must be checked every year.', covers: 'Households whose boiler we serviced', shown: 'Harbour Boilers serviced your boiler.', limits }
    const marketing = await site.api(reasons, 'POST', { ...words, kind: 'marketing', triggers: ['date:last_service'] })
    const service = await site.api(reasons, 'POST', { ...words, kind: 'service', triggers: ['job.completed'] })
    // Eleven months before today, with the month's end kept inside its month.
    const today = new Date(), last = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 11, 1))
    const end = new Date(Date.UTC(last.getUTCFullYear(), last.getUTCMonth() + 1, 0)).getUTCDate()
    last.setUTCDate(Math.min(today.getUTCDate(), end))
    const served = last.toISOString().slice(0, 10)
    const reminder = await at.draft({ name: 'Yearly service', date_trigger: { property: 'last_service', months: 11, hour_utc: 0 }, goal_event: 'booking.created',
      messages: [mail('Time for your yearly service', 0), mail('Shall we book it', 168)] })
    expect(reminder).toMatchObject({ starts_on: 'date:last_service', reason_id: marketing.id })
    for (const name of ['ann', 'ben', 'cat', 'dan']) await at.customer(name, { last_service: served })
    await at.customer('eve', { last_service: `${today.getUTCFullYear() - 2}-01-15` })
    await at.suppress('cat')
    await at.event('booking.created', 'dan', Date.now() - 5 * day)
    await at.activate(reminder.revision_id)
    // Due at midnight UTC today, so this activation starts just before it.
    await at.db.prepare('UPDATE customer_flow_runs SET started_at=started_at-?').bind(day).run()
    const pause = version => site.tool('mango.flows.pause', { revision_id: reminder.revision_id, version, action: 'pause', ...fresh() }, 'flows:pause')
    expect(await pause(1)).toMatchObject({ applied: true, state: 'paused' })
    await site.tick()
    expect(site.marketing()).toHaveLength(0)
    expect((await at.report(reminder.revision_id)).not_yet_started).toMatchObject({ would_get_it: 2,
      would_not: { suppressed: 1, 'goal-already-recorded': 1, 'due-before-activation': 1 } })
    await at.activate(reminder.revision_id)
    await at.settle(reminder.revision_id)
    expect(at.sent('Time for your yearly service')).toEqual(['ann', 'ben'])

    // A year after the job itself: a service message, also to someone who left the newsletter.
    const yearly = await at.draft({ name: 'Annual check', trigger: 'job.completed', goal_event: 'booking.created', messages: [mail('Your annual check is due', 8760), mail('A last note', 24)] })
    expect(yearly.reason_id).toBe(service.id)
    for (const name of ['fay', 'gil', 'hugo', 'ian']) await at.customer(name)
    await site.optOut('gil@example.test')
    await at.suppress('hugo')
    const done = Date.now() - 365 * day + 6000
    await at.activate(yearly.revision_id)
    for (const name of ['fay', 'gil', 'hugo', 'ian']) await at.event('job.completed', name, done)
    // An owner opt-out covers more than the newsletter. A newsletter link does not.
    await at.db.prepare("UPDATE surviving_opt_outs SET reason='recipient-unsubscribe',occurred_at=? WHERE reason='operator-recorded-opt-out'").bind(done - day).run()
    await at.db.prepare("UPDATE contacts SET email_status_at=? WHERE id=?").bind(done - day, at.people.get('gil')).run()
    await at.db.prepare("UPDATE contact_email_addresses SET channel_status_at=? WHERE contact_id=?").bind(done - day, at.people.get('gil')).run()
    const checked = await at.preview(yearly.revision_id)
    expect(checked.permission).toContain('Reaches a customer who left the newsletter earlier')
    expect(checked.messages[0].text).toContain('also goes to people who left our newsletter')
    expect(checked.who).toMatchObject({ would_get_it: 3, would_not: { suppressed: 1 } })
    await expect.poll(() => Date.now(), { timeout: 10000 }).toBeGreaterThan(done + 365 * day)
    await at.settle(yearly.revision_id)
    expect(at.sent('Your annual check is due')).toEqual(['fay', 'gil', 'ian'])
    // The link in a service message ends these messages, whichever kind.
    const link = site.marketing().find(send => send.to.startsWith('gil')).body.headers['List-Unsubscribe'].match(/<(https:[^>]+)>/)[1]
    expect((await site.request(site.origin + new URL(link).pathname + new URL(link).search, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' })).status).toBe(200)
    // A Worker from before customer flows closes a message nobody waits for. Back here the flow goes on.
    await at.db.prepare("UPDATE campaigns SET state='completed' WHERE active_revision_id IN (SELECT revision_id FROM customer_flow_nodes WHERE flow_id=?)").bind(yearly.revision_id).run()
    await at.pass(day)
    await at.event('booking.created', 'ian', Date.now() - 1000)
    await at.settle(yearly.revision_id)
    expect(at.sent('A last note')).toEqual(['fay'])
    expect((await at.report(yearly.revision_id)).exits).toEqual(expect.arrayContaining([
      { position: 2, reason: 'left-customer-messages', people: 1 }, { position: 2, reason: 'goal-recorded', people: 1 }]))

    // A dated service message is about the date itself. Leaving the newsletter
    // after that date stops it, however long the reminder still has to wait.
    await site.api('/api/settings/properties', 'POST', { key: 'installed_on', label: 'Installed on', type: 'date', options: [] })
    const { id: dated } = await site.api(reasons, 'POST', { ...words, kind: 'service', triggers: ['date:installed_on'] })
    const check = await at.draft({ name: 'Installation check', date_trigger: { property: 'installed_on', months: 11, hour_utc: 0 }, goal_event: 'booking.created',
      reason_id: dated, messages: [mail('Check your installation', 0)] })
    for (const [name, days] of [['lea', -1], ['max', 30]] as const) {
      const contact = await at.customer(name, { installed_on: served }), when = Date.parse(served) + days * day
      await site.optOut(name + '@example.test')
      await at.db.prepare("UPDATE surviving_opt_outs SET reason='recipient-unsubscribe',occurred_at=? WHERE reason='operator-recorded-opt-out'").bind(when).run()
      await at.db.prepare('UPDATE contacts SET email_status_at=? WHERE id=?').bind(when, contact).run()
      await at.db.prepare('UPDATE contact_email_addresses SET channel_status_at=? WHERE contact_id=?').bind(when, contact).run()
    }
    await at.activate(check.revision_id)
    await at.db.prepare('UPDATE customer_flow_runs SET started_at=started_at-? WHERE revision_id=?').bind(day, check.revision_id).run()
    expect((await at.preview(check.revision_id)).who).toMatchObject({ would_get_it: 1, would_not: { 'opted-out-since': 1 } })
    await site.tick()
    await expect.poll(async () => (await at.report(check.revision_id)).steps[0], { timeout: 20000 }).toMatchObject({ queued: 0, accepted: 1 })
    expect(at.sent('Check your installation')).toEqual(['lea'])
    // Their mail provider reports the unsubscribe instead of the link. It ends
    // these messages too, also for a job that is only done afterwards.
    await site.notify(site.marketing().find(send => send.to.startsWith('lea')), ['unsubscribe'])
    await at.event('job.completed', 'lea', Date.now())
    expect((await at.preview(yearly.revision_id)).who.would_not).toMatchObject({ 'left-customer-messages': 1 })

    // The owner withdraws one reason. The other flow waits behind Stop.
    await site.api(`${reasons}/${service.id}`, 'PUT', { action: 'withdraw' })
    expect(await at.report(yearly.revision_id)).toMatchObject({ state: 'retired', reason: { state: 'withdrawn' } })
    await at.pass(6 * day)
    const before = site.marketing().length
    await site.stop()
    await site.tick()
    await site.reopen()
    await site.tick()
    expect(site.marketing()).toHaveLength(before)
  })
}

/** A person answers for a customer flow the next day. What they were shown still holds. */
export async function nextDayCustomerYes() {
  await newsletter([], async site => {
    const at = await company(site)
    const { id: reason_id } = await site.api(reasons, 'POST', trialReason)
    const { revision_id } = await at.draft({ name: 'Win back', trigger: 'subscription.canceled', goal_event: 'subscription.created',
      reason_id, messages: [mail('Sorry to see you go', 0)] })
    await site.policy([automatic, sign])
    const args = { ...(await at.preview(revision_id)).activation, ...fresh() }
    const start = () => site.call('mango.flows.activate', args, 'flows:activate')
    const held = await start()
    expect(held.result.resultType).toBe('input_required')
    await site.advance(25 * hour)
    expect((await site.decide(held)).body.approval).toMatchObject({ state: 'executed', summary: {
      items: expect.arrayContaining([expect.stringMatching(/last possible send at most \d+ days after it is turned on/)]) } })
    expect((await site.decide(held)).body.approval.state).toBe('executed')
    const done = (await start()).result.structuredContent
    expect(done).toMatchObject({ activated: true })
    expect((await start()).result.structuredContent).toEqual(done)
    expect(await at.db.prepare('SELECT count(*) n FROM customer_flow_runs').first('n')).toBe(1)
  }, { movableClock: true })
}

/** A new installation without a mail provider hears what is missing from a flow preview. */
export async function missingOnNewInstallation() {
  const edge = await providerEdge(), site = await agentInstallation(edge, eventSigner(), { provider: 'none' })
  try {
    const draft = extra => site.tool('mango.flows.draft', { name: 'First', ...extra, ...fresh() }, 'flows:write')
    const preview = ({ revision_id }) => site.tool('mango.flows.preview', { revision_id, max_contacts: 4, tracking_enabled: false }, 'flows:read')
    const welcome = await preview(await draft({}))
    expect(welcome).toMatchObject({ provider: null, limits: null, maximum_usd_cents: null })
    expect(welcome.to_resolve).toEqual(expect.arrayContaining([expect.objectContaining({ blocker: 'owner_delegation_required', who: 'owner' }),
      expect.objectContaining({ blocker: 'mail.sender.v1.configured', who: 'owner' })]))
    const customer = await preview(await draft({ trigger: 'subscription.canceled', goal_event: 'subscription.created',
      // Characters cut in half by another tool stay readable HTML.
      messages: [{ ...mail('Come back', 0), html: '<p>Come back \udc00\udc00 soon.</p>' }] }))
    expect(customer).toMatchObject({ provider: null, reason: null, who: { named_by_trigger: 0 } })
    expect(customer.to_resolve).toContainEqual(expect.objectContaining({ blocker: 'owner_reason_required', who: 'owner' }))
    // Welcome limits set, mail still off and a policy that asks a person: the activation
    // is held. There is no mail provider to name as the payee, so none is shown.
    await enable(site)
    await site.policy([automatic, sign])
    const { activation } = await preview(await draft({ messages: [{ ...mail('Hello\u200F', 0), html: '<p title="Until Sunday">Hello \u202Bthere\u202C.</p>' }] }))
    const held = await site.call('mango.flows.activate', { ...activation, ...fresh() }, 'flows:activate')
    expect(held.status).toBe(200)
    expect(held.result?.resultType, JSON.stringify(held.body)).toBe('input_required')
    const { approval } = await site.person('/agents/api/approvals/' + held.result._meta['com.runeditrun/approval'].id)
    expect(approval.summary.amount).toMatchObject({ currency: 'USD' })
    expect(approval.summary).not.toHaveProperty('payee')
    expect(approval.summary.text).toMatch(/^Hello\[direction mark U\+200F\]\n\nHello \[direction mark U\+202B\]there\[direction mark U\+202C\]\./)
    expect(approval.summary.items).toContain('Shown on hover in email 1: “Until Sunday”')
  } finally {
    try { await site.close() } finally { await edge.close() }
  }
}
