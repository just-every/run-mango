import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { commit, error, fresh, newsletter } from './agent-newsletter'
import { control, enable, limits, preview, report, save, settings, start } from './welcome'

test('[FLOW-008] native drafts stay inert and spending needs an explicit owner decision',async ()=>{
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
    for (const window of [{enrollmentHours:24},{enrollmentHours:0,completionHours:36},
      {enrollmentHours:721,completionHours:0},{enrollmentHours:24,completionHours:529},
      {enrollmentHours:24,completionHours:-1},{enrollmentHours:1.5,completionHours:36}]) {
      await expect(site.api(settings,'PUT',{expectedId:'disabled',limits:{...limits,window}})).rejects.toThrow('HTTP 400')
    }
    await enable(site,{...limits,window:{enrollmentHours:24,completionHours:12}})
    const short = await preview(site,native.id)
    expect(short.timing.cutoff_hours).toBe(0)
    expect(short.blockers).toContain('insufficient_completion_time')
    expect((await start(site,{...short.activation,...fresh()})).result.structuredContent.activated).toBe(false)
    await enable(site,{...limits,window:{enrollmentHours:24,completionHours:36}})
    expect(error(await start(site,{...short.activation,...fresh()}))).toBe('approval_evidence_changed')
    const bounded = await preview(site,native.id)
    expect(bounded.timing).toMatchObject({cutoff_hours:24,last_handoff_hours:60})
    expect(bounded.maximum_usd_cents).toBe(48)
    await expect(enable(site)).rejects.toThrow('HTTP 400')
    expect((await preview(site,native.id)).activation).toEqual(bounded.activation)
    await enable(site,null)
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
    // Reach the end in the synthetic store, then let Cron retire the series.
    await (await site.database('DB')).prepare('UPDATE welcome_runs SET ends_at=? WHERE revision_id=?')
      .bind(Date.now()-1,native.id).run()
    await site.tick()
    expect(await report(site,native.id)).toMatchObject({state:'retired',authority_current:false})
    expect(site.marketing()).toHaveLength(0)
    await enable(site,{...limits,usdCentsPerAttempt:0,window:{enrollmentHours:1,completionHours:528}})
    const longest = await save(site,{messages:Array.from({length:4},(_,i)=>({
      subject:'Garden '+i,preheader:'Seasonal',html:'<p>Planting times</p>',delay_hours:i?168:0,
    }))})
    const full = await preview(site,longest.revision_id)
    expect(full.timing).toMatchObject({required_hours:528,cutoff_hours:1,last_handoff_hours:529})
    expect(full.maximum_usd_cents).toBe(0)
    expect(full.blockers).toEqual([])
    expect((await preview(site,native.id)).blockers).toContain('retired')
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

test('[FLOW-009] an ordinary campaign uses the same frequency window and stops a queued welcome',async ()=>{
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
})
