import { test, expect } from '@playwright/test'
import { error } from './agent-newsletter'
import { automatic, campaign, formDesk, publication } from './form-journey'
import { withWorkerBuilds } from './worker-builds'

const name = 'mango.subscribers.confirmation', scope = 'confirmations:read'
const legacy = 'forms:read forms:measure preferences:read reports:read reports:eligibility'
const unavailable = { status: 'unavailable' }

test('[FORM-001][FORM-004][SURFACE-007] distinguish confirmation handoffs behind identical public responses', async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  for (const page of [false, true]) await test.step(page ? 'published page' : 'hosted signup', async () => {
    if (previous) await withWorkerBuilds(previous, (site, upgrade, rollback) =>
      verify(site, page, upgrade, rollback), { readers: [], challenge: true })
    else await campaign(site => verify(site, page))
  })
})

async function verify(site, page: boolean, upgrade?, rollback?) {
  const desk = await formDesk(site)
  const discover = async () => (await site.tools(scope)).map(tool => tool.name)
  if (upgrade) expect(await discover()).toEqual([])
  if (page) {
    await desk.tool('draft', desk.create)
    await desk.tool('publish', publication(await desk.review()))
  }
  const url = page ? desk.pageUrl : site.origin + '/subscribe'
  const { disclosure } = page ? (await desk.info()).info : await site.api('/subscribe/info')
  const headers = { Origin:site.origin, 'Content-Type':'application/json', 'CF-Connecting-IP':'192.0.2.77' }
  const submit = async email => {
    const response = await site.request(url, { method:'POST', headers, body:JSON.stringify({
      email, consent:true, disclosure, 'cf-turnstile-response':crypto.randomUUID(),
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
  const { agents } = await site.person('/agents/api/agents')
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
    const referencePath = path + '/' + kind + '-reference/' + evidence.id + '?agent_id=' + agents[0].id
    const anonymous = await site.request(site.origin + referencePath)
    expect(anonymous.status).toBe(401)
    await anonymous.body.cancel()
    const response = await site.read(referencePath)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toContain('no-store')
    const { list_ref, subscriber_ref } = await response.json()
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
      'captured_at','confirmed_at','deferred_at','note','requested_at','status','surface','transport'])
  }
  expect(await site.status(name, first, legacy)).toBe(403)
  expect(error(await site.call(name, {email:accepted}, scope))).toBe('invalid_arguments')
  expect((await read({...first, email:rejected})).transport).toBe('accepted')
  expect(await read({...first,list_ref:second.list_ref})).toEqual(unavailable)
  expect(await read(await pair(accepted,'preference'))).toEqual(unavailable)
  expect(await site.tool('mango.subscribers.preference',first,'preferences:read')).toEqual(unavailable)
  expect((await site.otherAgent(name,first,scope)).result.structuredContent).toEqual(unavailable)
  expect(await confirm(acceptedSend)).toBe(200)
  await site.optOut(accepted)
  await site.waitForHandoff()
  // The network edge already has this request. Mango still has only a
  // prepared cost and authorization, so claiming even one attempt is unsafe.
  const gate = site.edge.behavior.holdTransactionalResponse()
  const resubmission = submit(accepted)
  let again
  try {
    await gate.arrived
    again = await pair(accepted,'confirmation',2)
    expect(await read(again)).toMatchObject({transport:'unknown', attempts:null, confirmed_at:null,
      attempt_started_at:null, acceptance_recorded_at:null})
  } finally {
    gate.release()
    await resubmission
  }
  expect(await read(again)).toMatchObject({transport:'accepted', attempts:1, confirmed_at:null})
  expect((await read(first)).confirmed_at).toEqual(expect.any(String))
  expect(attempts()).toBe(baseline + 4)
  await site.optOut(accepted)
  expect(await confirm(site.edge.sends.at(-1))).not.toBe(200)
  expect((await read(again)).confirmed_at).toBeNull()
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
  expect(error(await site.call(name,first,scope,state))).toBe('invalid_arguments')
  expect(error(await site.call(name,third,scope,state,crypto.randomUUID()))).toBe('approval_authority_lost')
  expect(await confirm(late)).toBe(200)
  await site.reopen()
  const after = await resume()
  expect(after.result.structuredContent).toMatchObject({transport:'uncertain',confirmed_at:expect.any(String),acceptance_recorded_at:null})
  expect(after.result._meta['com.runeditrun/receipt']).toEqual(before.result._meta['com.runeditrun/receipt'])
  await access.revoke()
  expect((await access.call(name,third)).status).toBe(401)
  const retired = await resume()
  expect(error(retired)).toBe('approval_authority_lost')
  expect(retired.result?.structuredContent).toBeUndefined()
  expect(retired.result?._meta?.['com.runeditrun/receipt']).toBeUndefined()
  await site.policy([automatic, {id:'deny',class:'sensitive',do:'blocked'}])
  expect(error(await site.call(name,third,scope))).toBe('policy_blocked')
  await site.policy([automatic, {id:'inspect',class:'sensitive',do:'review'}])
  expect((await site.call(name,third,scope)).decision.disposition).toBe('review')
  const audit = await site.person('/agents/api/audit?class=sensitive')
  expect(audit.differs_from_policy).toBe(0)
  expect(audit.rows.some(row => row.tool === name && row.decision === 'review')).toBe(true)
  const privateTerms = [accepted, rejected, lost, paced, 'attempt_started_at', 'acceptance_recorded_at',
    'confirmed_at', 'consent-confirmation:', ...[first,second,third,again,pacedPair].flatMap(args => Object.values(args))]
  for (const table of ['audit','events','approvals','calls','reviews','usage','relay']) {
    const db = await site.database('DB')
    const stored = JSON.stringify((await db.prepare('SELECT * FROM agent_door_' + table).all()).results)
    expect(privateTerms.some(value => stored.includes(String(value)))).toBe(false)
  }
  await site.policy([automatic])
  if (page) expect((await desk.page()).status).toBe(404)
  const withdrawn = await pair(accepted,'preference',2)
  const retained = async () => {
    const current = await site.tool('mango.subscribers.preference',withdrawn,'preferences:read')
    expect(current.preference.state).toBe('unsubscribed')
    expect((await access.call(name,third)).status).toBe(401)
    if (page) expect((await desk.page()).status).toBe(404)
    const db = await site.database('DB')
    expect(await db.prepare('SELECT count(*) n FROM recipient_steps').first('n')).toBe(0)
    expect(await db.prepare('SELECT count(*) n FROM consent_confirmations').first('n')).toBe(5)
    expect(attempts()).toBe(baseline + 4)
  }
  await retained()
  if (rollback) {
    await rollback()
    expect(await discover()).toEqual([])
    await retained()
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
  if (page) await site.stop()
  else await site.revokeConsent()
  await site.reopen()
  expect(await site.status(name,third,scope)).toBe(401)
  expect(attempts()).toBe(baseline + 4)
}
