import { mixedHistory } from './welcome-history'
import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { commit, error, fresh, newsletter, independentSteps } from './agent-newsletter'
import { control, enable, limits, preview, report, save, settings, start } from './welcome'
import { competingJobs, letterBetween, newsletterFirst } from './welcome-frequency'
import { ownerTurnsMailOn, standstillIsHeard } from './agent-company-mail'
import { missingOnNewInstallation, nextDayCustomerYes } from './customer-flows'

test('[FLOW-008] native drafts stay inert and spending needs an explicit owner decision',async ({page})=>{
  await test.step('a new installation hears what is missing',missingOnNewInstallation)
  await test.step('mail through the company waits for the owner, who is asked once',ownerTurnsMailOn)
  await test.step('a letter that cannot reach everybody in time is heard of in time',()=>standstillIsHeard(page))
  await test.step('a customer flow is approved the next day',nextDayCustomerYes)
  await newsletter([],async site=>{
    const {starters} = await site.api('/api/flow-drafts/starters')
    const store = graph => site.api('/api/flow-drafts','POST',graph)
    const native = await store(starters.find(s=>s.id==='welcome').graph)
    expect(native).toEqual({state:'draft',id:native.revisionId,revisionId:native.revisionId})
    const other = await store(starters.find(s=>s.id==='abandoned-checkout').graph)
    const inspect = id => site.call('mango.flows.preview',{revision_id:id,max_contacts:4,tracking_enabled:false},'flows:read')
    expect(error(await inspect(other.id))).toBe('invalid_arguments')
    expect(error(await inspect('unknown'))).toBe('approval_evidence_changed')
    const missing = await preview(site,native.id)
    expect(missing.blockers).toContain('owner_delegation_required')
    expect(missing.maximum_usd_cents).toBeNull()
    const {usdCentsPerAttempt,...unpriced} = limits
    await expect(site.api(settings,'PUT',{expectedId:'disabled',limits:unpriced})).rejects.toThrow('HTTP 400')
    await enable(site)
    const priced = await preview(site,native.id)
    expect(priced.maximum_usd_cents).toBe(48*usdCentsPerAttempt)
    expect(priced.authority).toMatchObject({reserved:false,scope_present:false,required_scope:'flows:activate'})
    await enable(site,{...limits,usdCentsPerAttempt:0})
    expect(error(await start(site,{...priced.activation,...fresh()}))).toBe('approval_evidence_changed')
    const free = await preview(site,native.id)
    expect(free.maximum_usd_cents).toBe(0)
    expect(free.blockers).toEqual([])
    const decision = await start(site,{...free.activation,...fresh()})
    expect(decision.result.structuredContent).toMatchObject({activated:true,maximum_usd_cents:0})
    expect(decision.decision.classes.some(f=>f.class==='money')).toBe(false)
    expect((await report(site,other.id)).state).toBe('draft')
    const active = await report(site,native.id)
    expect(active.ends_at-active.started_at).toBe(30*86400000)
    // An agent that was not told the id finds the running series and its end by itself.
    const running = async () => (await site.tool('mango.flows.options',{},'flows:read')).welcome_series
    expect(await running()).toMatchObject({revision_id:native.id,state:'live',max_contacts:free.activation.max_contacts,
      ends_at:new Date(active.ends_at).toISOString(),starts_for:expect.stringContaining('Imported readers')})
    // Reach the end in the synthetic store, then let Cron retire the series.
    await (await site.database('DB')).prepare('UPDATE welcome_runs SET ends_at=? WHERE revision_id=?')
      .bind(Date.now()-1,native.id).run()
    await site.tick()
    expect(await report(site,native.id)).toMatchObject({state:'retired',authority_current:false})
    expect(await running()).toBe(null)
    expect(site.marketing()).toHaveLength(0)
  })
})

test('[SURFACE-005] external and monetary ceilings apply to the full series including a resume',async ()=>{
  await newsletter([],async site=>{
    await enable(site)
    const {revision_id} = await save(site)
    const policy = (max,amount) => site.policy([
      {id:'otherwise',class:'*',do:'blocked'},
      ...['standard','live','commitment'].map(name=>({id:name,class:name,do:'autonomous'})),
      {id:'priced',class:'money',seed:'mango',max:{amount,currency:'USD'},do:'autonomous'},
      {id:'contacts',class:'external',max,max_per_day:8,seed:'mango',do:'autonomous'},
    ])
    const check = () => preview(site,revision_id)
    await policy(7,48)
    const args = {...(await check()).activation,...fresh()}
    expect((await check()).authority.disposition).toBe('blocked')
    expect(error(await start(site,args))).toBe('policy_blocked')
    await policy(8,47)
    expect(error(await start(site,{...args,...fresh()}))).toBe('policy_blocked')
    await policy(8,48)
    expect((await check()).authority.disposition).toBe('autonomous')
    const receipt = await start(site,{...args,...fresh()})
    expect(receipt.result.structuredContent.activated).toBe(true)
    expect(await control(site,revision_id,1)).toMatchObject({applied:true})
    const resume = await check()
    expect(resume.authority.disposition).toBe('blocked')
    expect(error(await start(site,{...resume.activation,...fresh()}))).toBe('policy_blocked')
    expect((await report(site,revision_id)).state).toBe('paused')
    expect(site.marketing()).toHaveLength(0)
  })
})

test('[FLOW-009][AUD-004] an ordinary campaign uses the same frequency window and stops a queued welcome',async ()=>{
  await independentSteps([
    ['An accepted issue stops a queued welcome', ordinaryCampaign],
    ['Lost issue responses and a definite refusal before welcome', newsletterFirst],
    ['A weekly letter only delays the rest of a seven-letter welcome', letterBetween],
    ['Older known handoff, newer lost response and retained return', mixedHistory],
    ['Simultaneous issue and welcome jobs, lookup expiry and late delivery', competingJobs],
  ])
})

async function ordinaryCampaign() {
  await newsletter([],async site=>{
    await enable(site)
    const {revision_id} = await save(site)
    const activate = async () => {
      const review = await preview(site,revision_id)
      expect((await start(site,{...review.activation,...fresh()})).result.structuredContent.activated).toBe(true)
    }
    await activate()
    expect(await control(site,revision_id,1)).toMatchObject({applied:true})
    await site.signup('fresh@example.test')
    await wait(650)
    const issue = await site.draft()
    expect((await site.send(commit(issue))).result.structuredContent.scheduled).toBe(true)
    await site.tick()
    await expect.poll(async ()=>(await site.report(issue.campaign_id)).results.accepted,{timeout:20000}).toBe(1)
    await activate()
    await site.tick()
    const read = () => report(site,revision_id)
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({frequency_exits:1,skipped:1})
    await site.tick()
    expect((await read()).steps[1]).toMatchObject({earlier_exits:1,skipped:1})
    expect(site.marketing().map(send=>send.body.subject)).toEqual(['Winter harvest'])
  })
}
