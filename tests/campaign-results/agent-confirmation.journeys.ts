import { test, expect } from '@playwright/test'
import { error, newsletter } from './agent-newsletter'
import { automatic, formDesk, publication } from './form-journey'
import { withWorkerBuilds } from './worker-builds'

const name = 'mango.subscribers.confirmation', scope = 'confirmations:read'
const trace = 'mango.subscribers.trace', traceScope = 'confirmations:trace'
const legacy = 'forms:read forms:measure preferences:read reports:read reports:eligibility'
const unavailable = { status: 'unavailable', id: 'signup_confirmation' }
const unknownPreference = { status: 'unavailable', id: 'subscriber_preference' }

for (const page of [false, true]) {
  const surface = page ? 'published page' : 'hosted signup'
  test(`[FORM-001][FORM-004][SURFACE-007] distinguish confirmation handoffs behind identical public responses on ${surface}`, async () => {
    // Allow three seconds for the next public POST to reach the real pacing guard.
    const options = { challenge: true, handoffsPerMinute: 20 }
    const previous = process.env.MANGO_PREVIOUS_DIST
    if (previous) await withWorkerBuilds(previous, (site, upgrade, rollback) =>
      verify(site, page, upgrade, rollback), { readers: [], ...options })
    else await newsletter([], site => verify(site, page), options)
  })
}

async function verify(site, page: boolean, upgrade?, rollback?) {
  const desk = await formDesk(site)
  const flows = '/api/flow-drafts'
  let welcome
  if (upgrade) {
    const { starters } = await site.api(flows + '/starters')
    const graph = starters.find(item => item.id === 'welcome').graph
    await site.api(flows,'POST',graph)
    welcome = await site.api(flows)
    expect(welcome.revisions[0].graph).toEqual(graph)
  }
  const discover = async () => (await site.tools(scope)).map(tool => tool.name)
  // The earlier signed build is .37 (no confirmation read) or .38 (pair read,
  // no trace). Take its read from the scopes that build itself publishes, and
  // require exactly that tool list and no trace before upgrade and after return.
  const earlierBuild = async () => {
    const response = await site.request(site.origin + '/.well-known/oauth-protected-resource/mcp')
    expect(response.status).toBe(200)
    const { scopes_supported } = await response.json()
    expect(scopes_supported).toEqual(expect.arrayContaining(['forms:read', 'campaigns:read']))
    expect(scopes_supported).not.toContain(traceScope)
    expect((await site.tools(traceScope)).map(tool => tool.name)).toEqual([])
    const tools = scopes_supported.includes(scope) ? [name] : []
    expect(await discover()).toEqual(tools)
    return tools
  }
  const earlier = upgrade ? await earlierBuild() : undefined
  if (page) {
    await desk.tool('draft', desk.create)
    await desk.tool('publish', publication(await desk.review()))
  }
  const url = page ? desk.pageUrl : site.origin + '/subscribe'
  const { disclosure } = page ? (await desk.info()).info : await site.api('/subscribe/info')
  const headers = { Origin:site.origin, 'Content-Type':'application/json', 'CF-Connecting-IP':'192.0.2.77' }
  // A company intake can keep just these fields from the public form exchange.
  // Use a fresh view for every POST, including the uncaptured repeat.
  const selectors: {form_receipt: string; embedded: boolean}[] = []
  const view = async (embedded = false) => {
    const response = await site.request(site.origin + '/subscribe/info', {method:'POST', headers,
      body:JSON.stringify({embedded, medium:embedded ? 'social' : 'email'})})
    expect(response.status).toBe(201)
    const { receipt } = await response.json()
    const selector = {form_receipt:receipt, embedded}
    selectors.push(selector)
    return selector
  }
  const inspect = selector => site.tool(trace, selector, traceScope)
  const submit = async (email, target = url, copy = disclosure, selector?) => {
    const formReceipt = page ? undefined : (selector ?? await view()).form_receipt
    const response = await site.request(target, { method:'POST', headers, body:JSON.stringify({
      email, consent:true, disclosure:copy, formReceipt, 'cf-turnstile-response':crypto.randomUUID(),
    }) })
    expect(response.status).toBe(202)
    expect(await response.json()).toEqual({status:'confirmation-required'})
  }
  const accepted = 'accepted@example.test', paced = 'paced@example.test'
  const rejected = 'rejected@example.test', lost = 'lost@example.test'
  const attempts = () => site.edge.behavior.attempts.length
  const baseline = attempts()
  await site.waitForHandoff()
  await submit(accepted)
  const acceptedSend = site.edge.sends.at(-1)
  await submit(paced)
  expect(attempts()).toBe(baseline + 1)
  site.edge.behavior.refuse(rejected, 400, 1)
  await site.waitForHandoff()
  await submit(rejected)
  await site.waitForHandoff()
  await submit(rejected)
  expect(attempts()).toBe(baseline + 2)
  site.edge.loseResponseFor(lost)
  await submit(lost)
  expect(attempts()).toBe(baseline + 3)
  expect(site.edge.sends.at(-1).outcome).toBe('lost')
  const link = send => send.body.content.find(part => part.type === 'text/plain').value.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0]
  const confirm = async send => {
    const url = link(send)
    expect(new URL(url).origin === site.origin).toBe(true)
    const response = await site.request(url,{method:'POST',headers,body:JSON.stringify({confirm:true})})
    await response.body.cancel()
    return response.status
  }
  const late = site.edge.sends.at(-1)
  const db = await site.database('DB')
  expect(await db.prepare("SELECT count(*) n FROM contacts WHERE email_status='pending'").first('n')).toBe(4)
  expect(await db.prepare('SELECT count(*) n FROM recipient_steps').first('n')).toBe(0)
  if (upgrade) await upgrade()
  expect(await discover()).toEqual([name])
  expect((await site.tools(legacy)).some(tool => tool.name === name)).toBe(false)
  if (page) {
    expect(await desk.measure(await desk.review())).toMatchObject({captures:4, pending:4, confirmations:0, confirmed_signups:0})
  } else {
    const { forms } = await site.tool('mango.forms.report', {}, 'forms:read')
    expect(forms.find(form => form.page === '/subscribe')).toMatchObject({
      submissions:5, captures:4, confirmation_requests:4, confirmations:0,
    })
  }
  const [originalView, deferredView, refusedView, duplicateView, lostView] = selectors
  // The earlier Worker recorded no POST per view, so its views stay unknown.
  const historical = !page && Boolean(upgrade)
  if (!page) {
    expect((await site.tools(traceScope)).map(tool => tool.name)).toEqual([trace])
    for (const grant of [scope, legacy, scope + ' ' + legacy]) {
      expect(await site.status(trace, originalView, grant)).toBe(403)
    }
    expect(await site.status(name, originalView, traceScope)).toBe(403)
    for (const args of [{email:accepted}, {form_receipt:accepted, embedded:false},
      {form_receipt:[originalView.form_receipt], embedded:false}, {form_receipt:originalView.form_receipt}]) {
      withheld(await site.call(trace,args,traceScope),'invalid_arguments')
    }
    expect(await inspect(duplicateView)).toEqual(unavailable)
    expect(await inspect({...originalView, embedded:true})).toEqual(unavailable)
    expect(await inspect({...originalView, form_receipt:crypto.randomUUID()})).toEqual(unavailable)
    for (const [args, outcome, attempts] of [[originalView,'accepted',1],[deferredView,'deferred',0],
      [refusedView,'rejected',1],[lostView,'uncertain',1]]) {
      expect(await inspect(args)).toMatchObject(historical ? unavailable
        : {status:'available', surface:'subscribe', transport:outcome, attempts, confirmed_at:null})
    }
  }
  // A second page can receive a repeat without acquiring the first page's request.
  const other = page ? await formDesk(site, 'summer-days') : null
  let otherCopy
  if (other) {
    await other.tool('draft', other.create)
    await other.tool('publish', publication(await other.review()))
    otherCopy = (await other.info()).info.disclosure
    await submit(accepted, other.pageUrl, otherCopy)
    expect(await other.measure(await other.review())).toMatchObject({captures:0, confirmations:0, confirmed_signups:0})
    expect(attempts()).toBe(baseline + 3)
  }
  const reader = new URLSearchParams(site.reader)
  const contact = async email => {
    const { contacts } = await site.api('/api/contacts/search?address=' + encodeURIComponent(email))
    expect(contacts).toHaveLength(1)
    return '/api/contacts/' + contacts[0].id
  }
  const pair = async (email, kind = 'confirmation', count = 1) => {
    const path = await contact(email)
    const { consent } = await site.api(path)
    expect(consent.length).toBe(count)
    const evidence = consent.find(row => !row.confirmedAt)
    const referencePath = path + '/' + kind + '-reference/' + evidence.id + '?' + reader
    if (email === rejected && kind === 'confirmation') {
      for (const field of ['client_id','consent']) {
        const incomplete = new URL(referencePath,site.origin)
        incomplete.searchParams.delete(field)
        const invalid = await site.read(incomplete.pathname + incomplete.search)
        expect(invalid.status).toBe(400)
        await invalid.body.cancel()
      }
    }
    const anonymous = await site.request(site.origin + referencePath)
    expect(anonymous.status).toBe(401)
    await anonymous.body.cancel()
    const requestedAt = Date.now()
    const response = await site.read(referencePath)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const { list_ref, subscriber_ref, expires_at } = await response.json()
    expect(Date.parse(expires_at)).toBeGreaterThanOrEqual(requestedAt + 86_400_000)
    expect(Date.parse(expires_at)).toBeLessThanOrEqual(Date.now() + 86_400_000)
    return { list_ref, subscriber_ref }
  }
  const read = args => site.tool(name, args, scope)
  const first = await pair(accepted), second = await pair(rejected), third = await pair(lost)
  const pacedPair = await pair(paced)
  for (const [args, transport] of [[first,'accepted'],[second,'rejected'],[third,'uncertain'],[pacedPair,'deferred']] as const) {
    const result = await read(args)
    expect(result).toMatchObject({status:'available',surface:page ? 'published_page' : 'subscribe',
      transport, attempts:transport === 'deferred' ? 0 : 1, confirmed_at:null,
      acceptance_recorded_at:transport === 'accepted' ? expect.any(String) : null,
      deferred_at:transport === 'deferred' ? expect.any(String) : null,
      attempt_started_at:transport === 'deferred' ? null : expect.any(String)})
    expect(Date.parse(result.requested_at)).toBeGreaterThanOrEqual(Date.parse(result.captured_at))
    expect(Date.parse(result.as_of)).toBeGreaterThanOrEqual(Date.parse(result.attempt_started_at ?? result.deferred_at))
    expect(Object.keys(result).sort()).toEqual(['acceptance_recorded_at','as_of','attempt_started_at','attempts',
      'captured_at','confirmed_at','deferred_at','id','note','requested_at','status','surface','transport'])
  }
  if (!page) {
    withheld(await site.call(trace,first,traceScope),'invalid_arguments')
    withheld(await site.call(name,originalView,scope),'invalid_arguments')
    const evidence = await read(first)
    expect(await inspect(originalView)).toEqual(historical ? unavailable : {...evidence, as_of:expect.any(String)})
  }
  expect(await site.status(name, first, legacy)).toBe(403)
  expect(error(await site.call(name, {email:accepted}, scope))).toBe('invalid_arguments')
  expect((await read({...first, email:rejected})).transport).toBe('accepted')
  expect(await read({...first,list_ref:second.list_ref})).toEqual(unavailable)
  expect(await read(await pair(accepted,'preference'))).toEqual(unavailable)
  expect(await site.tool('mango.subscribers.preference',first,'preferences:read')).toEqual(unknownPreference)
  expect((await site.otherAgent(name,first,scope)).result.structuredContent).toEqual(unavailable)
  for (const [consent, client] of [[crypto.randomUUID(), undefined], [undefined, crypto.randomUUID()]]) {
    const mismatch = await site.call(name,first,scope,undefined,consent,client)
    expect(mismatch.result.structuredContent).toEqual(unavailable)
  }
  expect(await confirm(acceptedSend)).toBe(200)
  await site.optOut(accepted)
  await site.waitForHandoff()
  // The network edge already has this request. Mango still has only a
  // prepared cost and authorization, so claiming even one attempt is unsafe.
  if (!page) await site.api('/api/audience/signup','PUT',{
    frequencyDisclosure:'Occasional newsletters', embedOrigins:['https://shop.example.test'],
  })
  const newView = page ? undefined : await view(true)
  const gate = site.edge.behavior.holdTransactionalResponse()
  const resubmission = other ? submit(accepted, other.pageUrl, otherCopy) : submit(accepted, url, disclosure, newView)
  let again
  try {
    await gate.arrived
    if (!page) expect(await inspect(newView)).toMatchObject({transport:'unknown', attempts:null, confirmed_at:null})
    again = await pair(accepted,'confirmation',2)
    expect(await read(again)).toMatchObject({transport:'unknown', attempts:null, confirmed_at:null,
      attempt_started_at:null, acceptance_recorded_at:null})
  } finally {
    gate.release()
    await resubmission
  }
  expect(await read(again)).toMatchObject({transport:'accepted', attempts:1, confirmed_at:null})
  const original = await read(first)
  expect(original.confirmed_at).toEqual(expect.any(String))
  if (!page) {
    expect(await inspect(originalView)).toEqual(historical ? unavailable : {...original, as_of:expect.any(String)})
    expect(await inspect(newView)).toEqual({...await read(again), as_of:expect.any(String)})
    expect(await inspect({...newView, embedded:false})).toEqual(unavailable)
  }
  expect(await read({...again, list_ref:first.list_ref})).toEqual(unavailable)
  expect(Date.parse((await read(again)).captured_at)).toBeGreaterThan(Date.parse(original.confirmed_at))
  if (other) {
    expect(await desk.measure(await desk.review())).toMatchObject({captures:4, confirmations:1, confirmed_signups:1})
    expect(await other.measure(await other.review())).toMatchObject({captures:1, confirmations:0, confirmed_signups:0})
  }
  expect(attempts()).toBe(baseline + 4)
  await site.optOut(accepted)
  expect(await confirm(site.edge.sends.at(-1))).not.toBe(200)
  expect((await read(again)).confirmed_at).toBeNull()
  if (!page) expect((await inspect(newView)).confirmed_at).toBeNull()
  await site.policy([automatic, {id:'hold',class:'sensitive',do:'approval',approver:['sponsor'],wait:'PT1H'}])
  const access = await site.revocable(scope)
  const held = await access.call(name,third)
  expect(held.result.resultType).toBe('input_required')
  expect(held.result.structuredContent).toBeUndefined()
  const state = held.result.requestState
  expect((await site.decide(held)).body.approval.state).toBe('executed')
  const resume = () => site.call(name,third,scope,state)
  const before = await resume()
  expect(before.result.structuredContent.confirmed_at).toBeNull()
  const receiptKey = 'com.runeditrun/receipt'
  const originalReceipt = before.result._meta[receiptKey]
  expect(Boolean(originalReceipt.id)).toBe(true)
  expect(originalReceipt.decision_id === held.decision.id).toBe(true)
  expect(error(await site.call(name,first,scope,state))).toBe('invalid_arguments')
  // A later credential carries a consent of its own. It collects the same read under the consent that asked.
  expect((await site.call(name,third,scope,state,crypto.randomUUID())).result._meta[receiptKey]).toEqual(originalReceipt)
  const continued = page || historical ? undefined : await approvedTrace(site, lostView, refusedView)
  expect(await confirm(late)).toBe(200)
  await site.reopen()
  const after = await resume()
  expect(after.result.structuredContent).toMatchObject({transport:'uncertain',confirmed_at:expect.any(String),acceptance_recorded_at:null})
  expect(after.result._meta[receiptKey]).toEqual(originalReceipt)
  if (continued) await continued(after.result.structuredContent)
  // The lost-response request crosses a UTC reporting boundary. The earlier
  // submission cohort can change without moving the confirmation into it.
  const boundary = after.result.structuredContent.confirmed_at
  const counts = async (from, to) => (await site.tool('mango.audiences.list',
    {list:'newsletter', from, to}, 'campaigns:read')).confirmed_opt_ins
  expect(await counts(original.captured_at, boundary)).toMatchObject({
    confirmed:1, confirmation_rate:{numerator:2,denominator:4}, excluded:{duplicate_submissions:1},
  })
  expect(await counts(boundary, after.result.structuredContent.as_of)).toMatchObject({
    confirmed:1, confirmation_rate:{numerator:0,denominator:0,rate:null},
    by_list:[{confirmed_by:{confirmation_link:1,imported_confirmation_time:0}}],
  })
  const poll = await site.revocable(scope)
  expect((await poll.call(name,third,state)).result.structuredContent).toEqual(expect.objectContaining({transport:'uncertain'}))
  await poll.revoke()
  const denied = await poll.call(name,third,state)
  expect(denied.status).toBe(401)
  expect(denied.result?.structuredContent).toBeUndefined()
  expect(denied.result?._meta?.['com.runeditrun/receipt']).toBeUndefined()
  expect((await resume()).result._meta[receiptKey]).toEqual(originalReceipt)
  await access.revoke()
  expect((await access.call(name,third)).status).toBe(401)
  withheld(await resume(),'approval_authority_lost')
  await site.policy([automatic, {id:'deny',class:'sensitive',do:'blocked'}])
  expect(error(await site.call(name,third,scope))).toBe('policy_blocked')
  if (!page) withheld(await site.call(trace,lostView,traceScope),'policy_blocked')
  await site.policy([automatic, {id:'inspect',class:'sensitive',do:'review'}])
  expect((await site.call(name,third,scope)).decision.disposition).toBe('review')
  if (!page) expect((await site.call(trace,lostView,traceScope)).decision.disposition).toBe('review')
  const audit = await site.person('/agents/api/audit?class=sensitive')
  expect(audit.differs_from_policy).toBe(0)
  expect(audit.rows.some(row => row.tool === name && row.decision === 'review')).toBe(true)
  if (!page) expect(audit.rows.some(row => row.tool === trace && row.decision === 'review')).toBe(true)
  const privateTerms = [...selectors.map(item => item.form_receipt), accepted, rejected, lost, paced, 'attempt_started_at', 'acceptance_recorded_at',
    'confirmed_at', 'consent-confirmation:', ...[first,second,third,again,pacedPair].flatMap(args => Object.values(args))]
  for (const table of ['audit','events','approvals','calls','reviews','usage','relay']) {
    const db = await site.database('DB')
    const stored = JSON.stringify((await db.prepare('SELECT * FROM agent_door_' + table).all()).results)
    expect(privateTerms.some(value => stored.includes(String(value)))).toBe(false)
  }
  await site.policy([automatic])
  // The policy changed under the page, so it is closed for now. The earlier build answers as if it never existed.
  if (page) expect((await desk.page()).status).toBe(503)
  const withdrawn = await pair(accepted,'preference',2)
  const retained = async (closed = 503) => {
    const current = await site.tool('mango.subscribers.preference',withdrawn,'preferences:read')
    expect(current.preference.state).toBe('unsubscribed')
    expect((await access.call(name,third)).status).toBe(401)
    if (page) expect((await desk.page()).status).toBe(closed)
    const db = await site.database('DB')
    expect(await db.prepare('SELECT count(*) n FROM recipient_steps').first('n')).toBe(0)
    expect(await db.prepare('SELECT count(*) n FROM consent_confirmations').first('n')).toBe(5)
    if (upgrade) {
      expect(await site.api(flows)).toEqual(welcome)
      expect(await db.prepare('SELECT count(*) n FROM welcome_runs').first('n')).toBe(0)
      expect(await db.prepare("SELECT count(*) n FROM pragma_table_info('recipient_steps') WHERE name='unsubscribe_method'").first('n')).toBe(1)
      expect((await db.prepare('SELECT * FROM pragma_foreign_key_check').all()).results).toEqual([])
    }
    expect(attempts()).toBe(baseline + 4)
  }
  await retained()
  if (rollback) {
    await rollback()
    expect(await earlierBuild()).toEqual(earlier)
    await retained(404)
    await upgrade()
    expect(await discover()).toEqual([name])
    await retained()
    expect((await read(second)).transport).toBe('rejected')
    expect((await read(third)).confirmed_at).toBe(after.result.structuredContent.confirmed_at)
  }
  let { receipt } = await site.api(await contact(accepted),'DELETE')
  while (receipt.state === 'pending') receipt = (await site.api('/api/audience/erasures/' + receipt.reference + '/resume','POST')).receipt
  expect(receipt.state).toBe('complete')
  expect(await read(first)).toEqual(unavailable)
  expect(await read(again)).toEqual(unavailable)
  expect(await site.tool('mango.subscribers.preference',withdrawn,'preferences:read')).toEqual(unknownPreference)
  if (!page) {
    expect(await inspect(originalView)).toEqual(unavailable)
    expect(await inspect(newView)).toEqual(unavailable)
    await importedHistory(site, reader, contact, counts)
  }
  // A new approval is still live when the Business stops or withdraws consent.
  await site.policy([automatic, {id:'hold',class:'sensitive',do:'approval',approver:['sponsor'],wait:'PT1H'}])
  const pending = await site.call(name,second,scope)
  expect(pending.result.resultType).toBe('input_required')
  expect((await site.decide(pending)).body.approval.state).toBe('executed')
  const retry = () => site.call(name,second,scope,pending.result.requestState)
  expect((await retry()).result.structuredContent.transport).toBe('rejected')
  const active = page ? undefined : await site.call(trace,refusedView,traceScope)
  if (active) {
    expect((await site.decide(active)).body.approval.state).toBe('executed')
    expect((await site.call(trace,refusedView,traceScope,active.result.requestState)).result.structuredContent)
      .toMatchObject(historical ? unavailable : {transport:'rejected'})
  }
  if (page) await site.stop()
  else await site.revokeConsent()
  await site.reopen()
  expect(await site.status(name,third,scope)).toBe(401)
  withheld(await retry(),'unauthenticated')
  expect(await site.status('mango.subscribers.preference',withdrawn,'preferences:read')).toBe(401)
  if (!page) {
    withheld(await site.call(trace,refusedView,traceScope),'unauthenticated')
    withheld(await site.call(trace,refusedView,traceScope,active.result.requestState),'unauthenticated')
    const renewed = crypto.randomUUID()
    const authorized = async args => {
      const request = await site.call(name,args,scope,undefined,renewed)
      expect(request.result.resultType).toBe('input_required')
      expect((await site.decide(request)).body.approval.state).toBe('executed')
      return (await site.call(name,args,scope,request.result.requestState,renewed)).result.structuredContent
    }
    expect(await authorized(second)).toEqual(unavailable)
    reader.set('consent',renewed)
    const reissued = await pair(rejected)
    expect(await authorized(reissued)).toMatchObject({transport:'rejected',attempts:1})
  }
  expect(attempts()).toBe(baseline + 4)
}

async function approvedTrace(site, selector, other) {
  const access = await site.revocable(traceScope)
  const held = await access.call(trace,selector)
  expect(held.result.resultType).toBe('input_required')
  expect(held.result.structuredContent).toBeUndefined()
  const state = held.result.requestState
  const decision = await site.decide(held)
  expect(decision.body.approval.state).toBe('executed')
  const resume = () => site.call(trace,selector,traceScope,state)
  const before = await resume()
  expect(before.result.structuredContent).toMatchObject({transport:'uncertain',confirmed_at:null})
  const key = 'com.runeditrun/receipt', receipt = before.result._meta[key]
  expect(receipt.decision_id === held.decision.id).toBe(true)
  const retained = JSON.stringify([held.body, decision.body, receipt])
  expect(retained.includes(selector.form_receipt)).toBe(false)
  expect(retained).not.toMatch(/attempt_started_at|confirmed_at|consent-confirmation:/)
  withheld(await site.call(trace,other,traceScope,state),'invalid_arguments')
  withheld(await site.call(trace,selector,traceScope,state,undefined,crypto.randomUUID()),'invalid_arguments')
  expect((await site.call(trace,selector,traceScope,state,crypto.randomUUID())).result._meta[key]).toEqual(receipt)
  withheld(await site.call(trace,selector,scope,state),'insufficient_scope')
  return async evidence => {
    const poll = await site.revocable(traceScope)
    const after = await poll.call(trace,selector,state)
    expect(after.result.structuredContent).toEqual({...evidence,as_of:expect.any(String)})
    expect(after.result._meta[key]).toEqual(receipt)
    await poll.revoke()
    withheld(await poll.call(trace,selector,state),'unauthenticated')
    expect((await resume()).result._meta[key]).toEqual(receipt)
    await access.revoke()
    withheld(await resume(),'approval_authority_lost')
  }
}

// A list can carry an earlier platform's confirmation time. It cannot
// supply evidence of a Mango confirmation request, attempt or affirmative POST.
async function importedHistory(site, reader, contact, counts) {
  const email = 'carried@example.test'
  const csv = 'Email Address,Email Marketing Status,OPTIN_TIME,CONFIRM_TIME\n' +
    email + ',subscribed,2026-09-01 10:00:00,2026-09-01 10:05:00'
  const { fingerprint } = await site.api('/api/audience/import-preview','POST',{
    files:[{name:'carried.csv',preset:'csv-subscribed',csv}],
    consent:{brandOrLegalSender:'Mango Garden',messageCategory:'newsletter',frequencyDisclosure:'Monthly',
      destinationJurisdiction:'AU',consentText:'Send me the Mango Garden letter.',consentVersion:'v1'},
  })
  let { job } = await site.api('/api/audience/imports','POST',{fingerprint})
  while (['queued','applying'].includes(job.state)) {
    job = (await site.api('/api/audience/imports/' + job.id + '/resume','POST',{})).job
  }
  expect(job.state).toBe('completed')
  expect(await counts('2026-09-01','2026-09-02')).toMatchObject({
    confirmed:1, by_list:[{confirmed_by:{confirmation_link:0,imported_confirmation_time:1}}],
  })
  const path = await contact(email)
  const { consent } = await site.api(path)
  expect(consent).toHaveLength(1)
  const response = await site.read(path + '/confirmation-reference/' + consent[0].id + '?' + reader)
  expect(response.status).toBe(404)
  expect(await response.json()).toEqual({error:'unavailable'})
}

function withheld(answer, code: string) {
  expect(error(answer)).toBe(code)
  expect(answer.result?.structuredContent).toBeUndefined()
  expect(answer.result?._meta?.['com.runeditrun/receipt']).toBeUndefined()
  expect(JSON.stringify(answer.body)).not.toMatch(/attempt_started_at|signup_confirmation|com.runeditrun\/receipt/)
}
