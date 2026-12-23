import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { automatic } from './form-journey'
import { fresh, newsletter, independentSteps } from './agent-newsletter'
import { advance, control, enable, limits, messages, preview, report, save, start } from './welcome'
import { separateReference, series, welcomeFirst, welcomeReaders } from './welcome-frequency'

async function firstCopies(site, readers: string[], read) {
  for (const email of readers) await site.signup(email)
  await wait(650)
  await site.tick()
  await expect.poll(async ()=>(await read()).steps[0],{timeout:30000}).toMatchObject({accepted:3,enrolled:3})
  return site.marketing()
}

// Use the recipient's real preference form and the original approved reads.
// A collects during withdrawal. B makes no read until after reversal.
async function topicWithdrawal(site) {
  const {revision_id, read} = await series(site)
  const readers = ['during','after','unchanged'].map(id=>id+'@example.test')
  const sends = await firstCopies(site,readers,read)
  // Changing the policy invalidates a live activation. Check retained copies
  // on this separate installation after retiring the series.
  expect((await control(site,revision_id,1,'retire')).applied).toBe(true)
  const selected = await welcomeReaders(site,readers)
  for (const reader of selected) expect((await reader.snapshot()).copies[0].disposition).toBe('accepted')
  await site.policy([automatic, {id:'hold',class:'sensitive',do:'approval',approver:['sponsor'],wait:'PT1H'}])
  const collect = []
  for (const {tool,args,scope} of selected) {
    const pending = await site.call(tool,args,scope)
    expect(pending.result.resultType).toBe('input_required')
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    const retry = async () => (await site.call(tool,args,scope,pending.result.requestState)).result.structuredContent
    collect.push(retry)
  }
  expect((await collect[0]()).copies[0].disposition).toBe('accepted')
  for (const [index, email] of readers.slice(0,2).entries()) {
    const html = sends.find(send=>send.to===email).body.content.find(part=>part.type==='text/html').value
    const link = html.match(/href="(https:\/\/[^"]+\/preferences\/[^"]+)"/)[1]
    for (const choice of ['no','yes']) {
      const page = await (await site.request(link)).text()
      const revision = page.match(/name="revision" value="([^"]*)"/)[1]
      const settingsRevision = page.match(/name="settingsRevision" value="([^"]*)"/)[1]
      const response = await site.request(link,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},
        body:new URLSearchParams({revision,settingsRevision,action:'save',pause:'0','topic:newsletter':choice}).toString()})
      expect(response.status).toBe(200)
      await response.body?.cancel()
      if (choice==='no' && index===0) {
        expect(await collect[0]()).toEqual({status:'unavailable',id:'subscriber_welcome'})
        expect((await collect[2]()).copies[0].disposition).toBe('accepted')
      }
    }
    expect(await collect[index]()).toEqual({status:'unavailable',id:'subscriber_welcome'})
    expect((await collect[2]()).copies[0].disposition).toBe('accepted')
  }
  await site.policy([automatic])
  await site.reopen()
  for (const reader of selected.slice(0,2)) expect(await reader.snapshot()).toEqual({status:'unavailable',id:'subscriber_welcome'})
  expect((await selected[2].snapshot()).copies[0].disposition).toBe('accepted')
  const replacement = await welcomeReaders(site,readers)
  for (const reader of replacement) expect((await reader.snapshot()).copies[0].disposition).toBe('accepted')
  for (const reader of selected) expect(await reader.snapshot()).toEqual({status:'unavailable',id:'subscriber_welcome'})
  expect(site.marketing()).toHaveLength(3)
}

test('[FLOW-009] opt-out, provider suppression and erasure between steps exit the series', async () => {
  await independentSteps([
    ['Opt-out, suppression and erasure', recipientExits],
    ['Topic withdrawal', () => newsletter([],topicWithdrawal)],
  ])
})

async function recipientExits() {
  await newsletter([],async site=>{
    await enable(site)
    const {revision_id} = await save(site)
    const read = () => report(site,revision_id)
    const check = await preview(site,revision_id,{max_contacts:3})
    expect((await start(site,{...check.activation,...fresh()})).result.structuredContent.activated).toBe(true)
    const readers = ['leave','complaint','erase','over'].map(n=>n+'@example.test')
    const sends = await firstCopies(site,readers,read)
    expect(sends.some(send=>send.to===readers[3])).toBe(false)
    await site.tick()
    const preference = await separateReference(site,readers[1],'preference')
    const [leaving,complaint,erased] = await welcomeReaders(site,readers.slice(0,3))
    expect((await leaving.snapshot()).copies[0]).toMatchObject({attempts:1,disposition:'accepted'})
    expect((await complaint.snapshot()).copies[0]).toMatchObject({attempts:1,disposition:'accepted'})
    expect((await erased.snapshot()).copies[0]).toMatchObject({attempts:1,disposition:'accepted'})
    await site.optOut(readers[0])
    await site.notify(sends.find(s=>s.to===readers[1]),['spamreport'])
    const occurred = new Date(Math.floor(sends.find(s=>s.to===readers[1]).at/1000)*1000).toISOString()
    // Consent loss now withholds even the previously visible copy history.
    expect(await leaving.snapshot()).toEqual({status:'unavailable',id:'subscriber_welcome'})
    expect(await complaint.snapshot()).toEqual({status:'unavailable',id:'subscriber_welcome'})
    expect((await erased.snapshot()).copies[0]).toMatchObject({attempts:1,disposition:'accepted'})
    const db = await site.database('DB')
    const copy = await db.prepare('SELECT complained_at,delivered_at,attempt_count FROM recipient_steps WHERE destination=? AND attempt_count=1')
      .bind(readers[1]).first()
    expect(copy).toMatchObject({complained_at:Date.parse(occurred),delivered_at:null,attempt_count:1})
    expect((await site.tool('mango.subscribers.preference',preference,'preferences:read')).suppression)
      .toEqual({source:'email_suppression',at:occurred})
    const {contacts} = await site.api('/api/contacts/search?address='+encodeURIComponent(readers[2]))
    let {receipt} = await site.api('/api/contacts/'+contacts[0].id,'DELETE')
    while (receipt.state==='pending') receipt = (await site.api('/api/audience/erasures/'+receipt.reference+'/resume','POST')).receipt
    expect(receipt.state).toBe('complete')
    await site.reopen()
    expect(await erased.snapshot()).toEqual({status:'unavailable',id:'subscriber_welcome'})
    expect(await (await site.database('DB')).prepare('SELECT count(*) n FROM welcome_readers').first('n')).toBe(0)
    await advance(site)
    await site.tick()
    await expect.poll(async ()=>(await read()).steps,{timeout:20000}).toMatchObject([
      {accepted:3,complained:1},{skipped:3,queued:0,erased:1,permission_exits:2},
    ])
    expect(await complaint.snapshot()).toEqual({status:'unavailable',id:'subscriber_welcome'})
    const next = await (await site.database('DB')).prepare('SELECT transport_disposition,attempt_count,provider_accepted_at FROM recipient_steps WHERE destination=? AND attempt_count=0')
      .bind(readers[1]).first()
    expect(next).toMatchObject({transport_disposition:'skipped',attempt_count:0,provider_accepted_at:null})
    expect(site.marketing()).toHaveLength(3)
  })
}

test('[FLOW-010][AUD-005] uncertain transport survives retirement, late signed facts and duplicate callbacks', async () => {
  await independentSteps([
    ['Retirement and late signed facts', uncertainTransport],
    ['A lost welcome response fences an approved issue', welcomeFirst],
  ])
})

async function uncertainTransport() {
  await newsletter([],async site=>{
    await enable(site)
    const {revision_id} = await save(site)
    const read = () => report(site,revision_id)
    const args = {...(await preview(site,revision_id)).activation,...fresh()}
    const receipt = (await start(site,args)).result.structuredContent
    const email = 'lost@example.test'
    await site.signup(email)
    await wait(650)
    site.edge.loseResponseFor(email)
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout:30000}).toMatchObject({handoff_unknown:1,accepted:0})
    await expect.poll(()=>site.marketing().length).toBe(1)
    const [{snapshot}] = await welcomeReaders(site,[email])
    expect((await snapshot()).copies[0]).toMatchObject({run_state:'live',disposition:'handoff-unknown',
      attempts:1,provider_accepted_at:null,delivered_at:null})
    expect(await control(site,revision_id,1,'retire')).toMatchObject({applied:true})
    await site.reopen()
    await site.tick()
    expect((await start(site,args)).result.structuredContent).toEqual(receipt)
    expect((await read()).steps).toMatchObject([{handoff_unknown:1},{retired:1}])
    const [attempt] = site.marketing()
    const accepted = new Date(Math.floor(attempt.at/1000)*1000).toISOString()
    expect((await snapshot()).copies).toMatchObject([
      {run_state:'retired',disposition:'handoff-unknown',attempts:1},
      {run_state:'retired',disposition:'skipped',attempts:0,projected_due_at:null},
    ])
    await site.notify(attempt,['processed'])
    expect((await snapshot()).copies[0]).toMatchObject({run_state:'retired',attempts:1,
      handed_off_at:null,provider_accepted_at:accepted,delivered_at:null})
    expect((await read()).steps[0]).toMatchObject({accepted:1,handoff_unknown:0,delivered:0})
    await site.notify(attempt,['processed','delivered'])
    await site.notify(attempt,['delivered'])
    await site.tick()
    expect(await read()).toMatchObject({state:'retired',steps:[{delivered:1,accepted:1},{retired:1}]})
    expect((await snapshot()).copies[0]).toMatchObject({run_state:'retired',attempts:1,
      handed_off_at:null,provider_accepted_at:accepted,delivered_at:accepted})
    expect(site.marketing()).toHaveLength(1)
  })
}

test('[FLOW-013] tracking needs explicit permission and the shared daily ceiling survives a replacement',async ()=>{
  await newsletter([],async site=>{
    await enable(site,{...limits,allowClicks:false})
    await site.api('/api/settings/link-hosts','PUT',{hosts:'shop.example.test'})
    const {revision_id} = await save(site,{messages:[{...messages[0],html:'<p>Read <a href="https://shop.example.test/market">market news</a>.</p>'}]})
    await site.api('/api/insights/open-tracking','PUT',{enabled:true})
    const tracked = {tracking_enabled:true}
    expect((await preview(site,revision_id,tracked)).blockers).toContain('tracking_not_delegated')
    await enable(site,{...limits,dailyAttempts:1})
    const checked = await preview(site,revision_id,tracked)
    expect(checked.blockers).toEqual([])
    expect((await start(site,{...checked.activation,...fresh()})).result.structuredContent.activated).toBe(true)
    await site.signup('first@example.test')
    await site.signup('second@example.test')
    await wait(650)
    await site.tick()
    const read = () => report(site,revision_id)
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({accepted:1,queued:1})
    const html = site.marketing()[0].body.content.find(p=>p.type==='text/html').value
    const pixel = html.match(/data-mango-open-estimate="1" src="([^"]+)"/)[1]
    for (let i=0;i<2;i++) {
      const response = await site.request(pixel)
      expect(response.status).toBe(200)
      await response.body?.cancel()
    }
    const link = html.match(/href="(https:\/\/[^" ]+\/l\/[^" ]+)"/)[1]
    for (const agent of ['Proofpoint URL scanner','Mozilla/5.0','Mozilla/5.0']) {
      const clicked = await site.request(link,{headers:{'User-Agent':agent}})
      expect(clicked.status).toBe(302)
      await clicked.body?.cancel()
    }
    expect(await read()).toMatchObject({attempts_today:1,authority_current:false,steps:[{clicked:1,open_estimates:1}]})
    await control(site,revision_id,1,'retire')
    const next = await save(site)
    const nextCheck = await preview(site,next.revision_id)
    expect((await start(site,{...nextCheck.activation,...fresh()})).result.structuredContent.activated).toBe(true)
    await site.signup('third@example.test')
    await site.tick()
    expect(await report(site,next.revision_id)).toMatchObject({attempts_today:1,authority_current:false})
    expect(site.marketing()).toHaveLength(1)
  })
})
