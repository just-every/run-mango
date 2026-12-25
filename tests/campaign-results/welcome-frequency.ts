import { emailFrequencyConflict } from '../../src/core/features/lifecycle/marketing-history'
import { expect } from '@playwright/test'
import { commit, error, fresh, newsletter, sendTime } from './agent-newsletter'
import { control, enable, limits, preview, report, save, start } from './welcome'

const timeout = 30000
const day = 86400000

// Read the exact predicate shared by both guarded writes on the Worker's
// persisted steps. A real HTTP round trip can't be timed to one millisecond.
export async function checkBoundary(db, occurrence: number, window: number, effective = window) {
  const conflicts = (at: number) => db.prepare(`SELECT count(*) n FROM recipient_steps history
    WHERE ${emailFrequencyConflict}`).bind(at,window).first('n')
  expect(await conflicts(occurrence + effective - 1)).toBe(1)
  expect(await conflicts(occurrence + effective)).toBe(0)
}

export async function series(site) {
  await enable(site)
  const { revision_id } = await save(site)
  const activate = async (requireApproval = false) => {
    const checked = await preview(site,revision_id)
    const args = {...checked.activation,...fresh()}
    if (requireApproval) {
      const held = await start(site,args)
      expect(held.result.resultType).toBe('input_required')
      expect((await site.decide(held)).body.approval.state).toBe('executed')
    }
    expect((await start(site,args)).result.structuredContent.activated).toBe(true)
  }
  await activate()
  return { revision_id, activate, read: () => report(site,revision_id) }
}

// A response was lost *after* the edge accepted the request. Wait for the
// Worker to release its lease, rather than mistaking an in-flight call for loss.
async function lost(site, email: string) {
  const db = await site.database('DB')
  await expect.poll(async () => db.prepare(`SELECT attempt_count,handed_off_at,provider_accepted_at,delivered_at
    FROM recipient_steps WHERE destination=? AND transport_disposition='handoff-unknown'
      AND lease_token IS NULL`).bind(email).first(), {timeout})
    .toEqual({attempt_count:1,handed_off_at:null,provider_accepted_at:null,delivered_at:null})
  expect(await db.prepare('SELECT count(*) n FROM delivery_facts').first('n')).toBe(0)
  const sends = site.marketing().filter(send => send.to===email)
  expect(sends.map(send=>send.outcome)).toEqual(['lost'])
  expect(Date.now()-sends[0].at).toBeLessThan(day)
  return sends[0]
}

export async function newsletterFirst() {
  await newsletter([],async site=>{
    const {revision_id,activate,read} = await series(site)
    expect(await control(site,revision_id,1)).toMatchObject({applied:true,state:'paused'})
    const [unknown,early,refused] = ['unknown','early','refused'].map(name=>name+'@example.test')
    for (const email of [unknown,early,refused]) await site.signup(email)
    await site.waitForHandoff()
    // Approval alone consumes no frequency. Cancel before any job is due.
    const untouched = await site.draft({send_at:sendTime(Date.now()+day).slice(0,10)+'T10:00'})
    expect((await site.send(commit(untouched))).result.structuredContent.recipients).toBe(3)
    await site.api('/api/campaigns/'+untouched.campaign_id+'/cancel','POST',{})
    expect(await site.evidence(untouched)).toMatchObject({atApproval:3,steps:[{
      checked:0,pending:0,atDispatch:null,recordedAcceptances:0,
    }]})
    expect(site.marketing()).toHaveLength(0)
    site.edge.loseResponseFor(unknown)
    site.edge.loseResponseFor(early)
    site.edge.behavior.refuse(refused,400,1)
    const before = site.edge.behavior.attempts.length
    const issue = await site.draft()
    expect((await site.send(commit(issue))).result.structuredContent.recipients).toBe(3)
    await site.tick()
    const results = async () => (await site.report(issue.campaign_id)).results
    await expect.poll(results,{timeout}).toMatchObject({queued:0,failed:1,handoff_unknown:2,accepted:0,delivered:0})
    const first = await lost(site,unknown)
    await site.notify(await lost(site,early),['processed'])
    expect(await results()).toMatchObject({handoff_unknown:1,accepted:1,delivered:0})
    await site.reopen()
    await activate()
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout}).toMatchObject({queued:0})
    expect(site.marketing().filter(send=>send.body.subject==='Welcome').map(send=>send.to)).toEqual([refused])
    expect((await read()).steps[0]).toMatchObject({frequency_exits:2,skipped:2,accepted:1})
    expect(site.edge.behavior.attempts.slice(before).map(a=>a.status).sort()).toEqual([202,202,202,400])
    expect(Date.now()-first.at).toBeLessThan(day)
    await site.notify(first,['processed','processed'])
    await site.tick()
    expect(await results()).toMatchObject({handoff_unknown:0,accepted:2,delivered:0,failed:1})
    expect((await read()).steps[1]).toMatchObject({earlier_exits:2,queued:1})
    expect(site.marketing()).toHaveLength(3)
  })
}

// A weekly letter lands the day before a welcome email. The reader still gets
// the rest of a series as long as the one their old tool sent.
export async function letterBetween() {
  await newsletter([],async site=>{
    const hours = (n: number) => site.advance(n*3600000), reader = 'between@example.test'
    await enable(site,{...limits,runDays:120})
    const subjects = ['One','Two','Three','Four','Five','Six','Seven']
    const {revision_id} = await save(site,{messages:subjects.map((subject,index) => ({subject,preheader:'Letter '+subject,
      html:`<p>${subject}</p>`,delay_hours:index ? 48 : 0}))})
    const checked = await preview(site,revision_id)
    expect(checked).toMatchObject({blockers:[],lifetime_days:120,maximum_messages:28})
    expect(checked.messages.map(message=>message.subject)).toEqual(subjects)
    expect((await start(site,{...checked.activation,...fresh()})).result.structuredContent.activated).toBe(true)
    const run = await report(site,revision_id), step = async (index: number) => (await report(site,revision_id)).steps[index]
    expect(run.ends_at-run.started_at).toBe(120*day)
    const accepted = async (index: number) => {
      await site.tick()
      await expect.poll(()=>step(index),{timeout}).toMatchObject({accepted:1})
    }
    await site.signup(reader)
    await site.waitForHandoff()
    await accepted(0)
    await hours(47)
    await site.tick()
    const issue = await site.draft({send_at:sendTime(site.now())})
    // The next letter of the series is due in an hour. A reader who gets it first would miss this issue, and the review says so.
    expect(issue.advisories.find(item => item.check === 'schedule.series')?.says).toContain('1 person on this list also gets a welcome letter')
    expect((await site.send(commit(issue))).result.structuredContent.recipients).toBe(1)
    await site.tick()
    await expect.poll(async ()=>(await site.report(issue.campaign_id)).results.accepted,{timeout}).toBe(1)
    await hours(2)
    await site.tick()
    await expect.poll(async ()=>(await (await site.database('DB')).prepare(`SELECT last_error_code FROM recipient_steps
      WHERE transport_disposition='queued' AND scheduled_at IS NOT NULL`).first('last_error_code')),{timeout}).toBe('frequency-window')
    expect(await step(1)).toMatchObject({queued:1,skipped:0,accepted:0})
    await hours(23)
    await accepted(1)
    await hours(49)
    await accepted(2)
    expect(site.marketing().map(send=>send.body.subject)).toEqual(['One','Winter harvest','Two','Three'])
  },{movableClock:true})
}

export async function separateReference(site, email: string, kind: 'preference' | 'confirmation') {
  const {contacts} = await site.api('/api/contacts/search?address='+encodeURIComponent(email))
  expect(contacts).toHaveLength(1)
  const path = '/api/contacts/'+contacts[0].id
  const {consent} = await site.api(path)
  expect(consent).toHaveLength(1)
  const {list_ref,subscriber_ref} = await site.api(path+'/'+kind+'-reference/'+consent[0].id+'?'+new URLSearchParams(site.reader))
  return {list_ref,subscriber_ref}
}

export async function welcomeReaders(site, readers: string[]) {
  const tool = 'mango.subscribers.welcome', scope = 'welcome:read'
  const {sender} = await site.api('/subscribe/info')
  const {welcome_ref} = await site.api('/api/settings/welcome-readers','PUT',{...site.reader,selection:{sender,readers}})
  const call = await site.delegate(scope)
  return readers.map((_,index) => {
    const args = {welcome_ref,position:index+1}
    const snapshot = async () => {
      const before = Date.now()
      const result = (await call(tool,args)).result.structuredContent
      if (result.status === 'available') {
        expect(Date.parse(result.as_of)).toBeGreaterThanOrEqual(before)
        expect(Date.parse(result.as_of)).toBeLessThanOrEqual(Date.now())
      }
      return result
    }
    return {tool,scope,args,snapshot}
  })
}

export async function welcomeFirst() {
  const other = 'existing@example.test', email = 'fresh@example.test'
  await newsletter([other],async site=>{
    const {read} = await series(site)
    await site.signup(email)
    await site.waitForHandoff()
    site.queues.hold()
    const issue = await site.draft()
    const args = commit(issue)
    const receipt = (await site.send(args)).result.structuredContent
    expect(receipt.recipients).toBe(2)
    const campaign = '/api/campaigns/'+issue.campaign_id
    await site.api(campaign+'/pause','POST',{})
    const next = await site.draft({subject:'Later issue',send_at:sendTime(Date.now()+day).slice(0,10)+'T10:00'})
    expect(next.eligible_recipients).toBe(2)
    const before = site.edge.behavior.attempts.length
    site.edge.loseResponseFor(email)
    let inFlight
    const release = site.edge.behavior.holdMarketingResponse()
    try {
      const arrived = site.edge.behavior.nextMarketingRequest()
      site.queues.release()
      await site.tick()
      await arrived
      expect(site.marketing()[0].body.subject).toBe('Welcome')
      inFlight = await site.review(next.campaign_id)
    } finally {
      release()
    }
    const first = await lost(site,email)
    await site.reopen()
    expect((await read()).steps[0]).toMatchObject({accepted:0,delivered:0,handoff_unknown:1})
    expect((await site.send(args)).result.structuredContent).toEqual(receipt)
    // The frozen issue retains both readers. A fresh approval must drop
    // the uncertain one even before the first issue reaches dispatch.
    const current = await site.review(next.campaign_id)
    const stale = await site.send(commit(next))
    const scheduled = await site.send(commit(current))
    await site.api(campaign+'/resume','POST',{})
    await site.tick()
    await expect.poll(async ()=>(await site.report(issue.campaign_id)).results.queued,{timeout}).toBe(0)
    expect(site.marketing().map(send=>[send.body.subject,send.to])).toEqual([['Welcome',email],['Winter harvest',other]])
    expect(site.edge.behavior.attempts.slice(before).map(a=>a.to)).toEqual([email,other])
    expect(inFlight.eligible_recipients).toBe(1)
    expect(error(stale)).toBe('approval_evidence_changed')
    expect(current.eligible_recipients).toBe(1)
    expect(scheduled.result.structuredContent.recipients).toBe(1)
    expect(await site.evidence(current)).toMatchObject({atApproval:1,steps:[{atDispatch:null,pending:1}]})
    const evidence = await site.evidence(issue)
    expect(evidence).toMatchObject({atApproval:2,steps:[{atDispatch:1,observed:{eligible:1,other:1},recordedAcceptances:1}]})
    expect(Date.now()-first.at).toBeLessThan(day)
    // Check the same reader across the late callback and the next Cron.
    // Neither a lost response nor a signed fact writes the child's schedule.
    const confirmation = await separateReference(site,email,'confirmation')
    const [{tool,scope,args:selector,snapshot}] = await welcomeReaders(site,[email])
    expect(await site.status(tool,selector,'confirmations:read')).toBe(403)
    expect(await site.status('mango.subscribers.confirmation',confirmation,scope)).toBe(403)
    expect(error(await site.call(tool,confirmation,scope))).toBe('invalid_arguments')
    expect(error(await site.call('mango.subscribers.confirmation',selector,'confirmations:read'))).toBe('invalid_arguments')
    const inspect = async () => {
      const result = await snapshot()
      expect(result).toMatchObject({status:'available',history:'observed',channel:'email',truncated:false})
      expect(result.copies).toHaveLength(2)
      return result.copies
    }
    const waiting = {step:2,disposition:'queued',attempts:0,due_at:null,next_attempt_at:null,projected_due_at:null,
      first_attempt_at:null,handed_off_at:null,provider_accepted_at:null,delivered_at:null}
    const beforeCallback = await inspect()
    expect(beforeCallback).toMatchObject([
      {step:1,disposition:'handoff-unknown',attempts:1,first_attempt_at:expect.any(String),handoff_started_at:expect.any(String),
        handed_off_at:null,provider_accepted_at:null,delivered_at:null},waiting,
    ])
    await site.notify(first,['processed'])
    const accepted = Math.floor(first.at/1000)*1000
    const due = new Date(accepted+day).toISOString()
    const afterCallback = await inspect()
    expect(afterCallback[0]).toMatchObject({attempts:1,handed_off_at:null,provider_accepted_at:new Date(accepted).toISOString(),delivered_at:null})
    expect(afterCallback[1]).toEqual({...beforeCallback[1],projected_due_at:due})
    expect((await read()).steps[1]).toMatchObject({queued:1,awaiting_prior:1})
    await site.tick()
    const afterCron = await inspect()
    expect(afterCron[1]).toMatchObject({...waiting,due_at:due,next_attempt_at:due,
      deadline_at:new Date(accepted+day+6*3600000).toISOString()})
    expect((await read()).steps[1]).toMatchObject({queued:1,awaiting_prior:0})
    expect((await read()).steps[0]).toMatchObject({handed_off:0,accepted:1,delivered:0,handoff_unknown:0})
    expect(await site.evidence(issue)).toEqual(evidence)
    const db = await site.database('DB')
    const clocks = await db.prepare(`SELECT handed_off_at,provider_accepted_at,delivered_at,updated_at
      FROM recipient_steps WHERE destination=? AND attempt_count=1`).bind(email).first()
    expect(clocks).toMatchObject({handed_off_at:null,provider_accepted_at:Math.floor(first.at/1000)*1000,delivered_at:null})
    expect(clocks.updated_at).toBeGreaterThan(clocks.provider_accepted_at)
    const fact = await db.prepare("SELECT provider_occurred_at,created_at FROM delivery_facts WHERE kind='accepted'").first()
    expect(fact.provider_occurred_at).toBe(clocks.provider_accepted_at)
    expect(fact.created_at).toBeGreaterThan(fact.provider_occurred_at)
    expect(site.marketing()).toHaveLength(2)
  })
}

// Both jobs become runnable together. Either may win. The edge loses
// the response and the competing job must exit without a second request.
export async function competingJobs() {
  await newsletter([],async site=>{
    await series(site)
    site.queues.hold()
    const email = 'race@example.test'
    await site.signup(email)
    await site.tick()
    const issue = await site.draft()
    expect((await site.send(commit(issue))).result.structuredContent.recipients).toBe(1)
    const before = site.edge.behavior.attempts.length
    await site.waitForHandoff()
    site.edge.loseResponseFor(email)
    const db = await site.database('DB')
    const due = async () => (await db.prepare(`SELECT transport_disposition,skip_reason,attempt_count
      FROM recipient_steps WHERE destination=? AND (revision_id=? OR scheduled_at IS NOT NULL) ORDER BY attempt_count`)
      .bind(email,issue.revision_id).all()).results
    expect(await due()).toMatchObject([{transport_disposition:'queued'},{transport_disposition:'queued'}])
    site.queues.release()
    await Promise.all([site.tick(),site.tick()])
    const first = await lost(site,email)
    await expect.poll(due,{timeout}).toEqual([
      {transport_disposition:'skipped',skip_reason:'frequency-window',attempt_count:0},
      {transport_disposition:'handoff-unknown',skip_reason:null,attempt_count:1},
    ])
    // An unclear copy may have arrived, so it holds the ordinary window.
    const draft = await site.draft()
    const check = () => site.api('/api/campaigns/'+draft.campaign_id+'/checks','POST',{revisionId:draft.revision_id})
    expect(await check()).toMatchObject({eligibleCount:0,exclusions:[{reason:'frequency-window',count:1}]})
    // Age only the disposable clocks. The reader becomes free for a later
    // issue, while the unclear copy itself stays open and is never repeated.
    await db.prepare(`UPDATE recipient_steps SET handoff_started_at=handoff_started_at-?,
      first_attempt_at=first_attempt_at-?,send_by_at=?,reconcile_until=?
      WHERE transport_disposition='handoff-unknown'`).bind(2*day,2*day,Date.now()-day,Date.now()-1).run()
    await site.reopen()
    await site.tick()
    expect((await check()).eligibleCount).toBe(1)
    // A two-day-old signed delivery observed now settles the copy.
    // A reader's longer interval still wins.
    await site.notify({...first,at:first.at-2*day},['delivered'])
    expect((await check()).eligibleCount).toBe(1)
    const settled = await (await site.database('DB')).prepare(`SELECT handed_off_at,provider_accepted_at,delivered_at
      FROM recipient_steps WHERE transport_disposition='delivered'`).first()
    expect(settled).toEqual({handed_off_at:null,provider_accepted_at:null,delivered_at:Math.floor(first.at/1000)*1000-2*day})
    const html = first.body.content.find(part=>part.type==='text/html').value
    const link = html.match(/href="(https:\/\/[^"]+\/preferences\/[^"]+)"/)[1]
    const saved = await site.request(link,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({revision:'',settingsRevision:'',action:'save',pause:'0',frequency:'7'}).toString()})
    expect(saved.status).toBe(200)
    await saved.body?.cancel()
    expect(await check()).toMatchObject({eligibleCount:0,exclusions:[{reason:'recipient-frequency-window',count:1}]})
    await checkBoundary(await site.database('DB'),settled.delivered_at,day,7*day)
    await checkBoundary(await site.database('DB'),settled.delivered_at,30*day)
    expect(site.edge.behavior.attempts.slice(before).map(row=>row.to)).toEqual([email])
    expect(site.marketing()).toHaveLength(1)
  })
}
