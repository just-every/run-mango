import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { expiredManager } from './welcome-recovery'
import { error, fresh, newsletter } from './agent-newsletter'
import { activate, control, enable, limits, pause, preview, report, save, settings, start } from './welcome'

async function queued(site) {
  await enable(site)
  const {revision_id} = await save(site)
  const args = {...(await preview(site,revision_id)).activation,...fresh()}
  expect((await start(site,args)).result.structuredContent.activated).toBe(true)
  site.queues.hold()
  await site.signup('queued@example.test')
  await site.tick()
  expect((await report(site,revision_id)).steps).toMatchObject([{queued:1},{queued:1}])
  return args
}

test('[FLOW-011] pause holds the existing queue and preserves new triggers until a fresh decision',async ()=>{
  await newsletter([],async site=>{
    const args = await queued(site)
    const {revision_id} = args
    const read = () => report(site,revision_id)
    const stop = {revision_id,version:1,action:'pause',...fresh()}
    expect(await site.status(pause,stop,'flows:activate')).toBe(403)
    const receipt = await site.tool(pause,stop,'flows:pause')
    expect(receipt).toMatchObject({applied:true,state:'paused',version:2})
    site.queues.release()
    await site.reopen()
    await site.signup('during@example.test')
    await site.tick()
    expect(await read()).toMatchObject({state:'paused',authority_current:false,waiting_confirmations:1,steps:[{queued:1},{queued:1}]})
    expect(error(await start(site,{...args,...fresh()}))).toBe('approval_evidence_changed')
    const checked = await preview(site,revision_id)
    expect(checked.blockers).toEqual([])
    expect(site.marketing()).toHaveLength(0)
    await wait(650)
    const resumed = await start(site,{...checked.activation,...fresh()})
    expect(resumed.result.structuredContent).toMatchObject({activated:true,version:3})
    expect(await site.tool(pause,stop,'flows:pause')).toEqual(receipt)
    expect(await control(site,revision_id,1)).toMatchObject({applied:false})
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({enrolled:2,accepted:2})
    expect(new Set(site.marketing().map(send=>send.to)).size).toBe(2)
    await expect(site.api(settings,'PUT',{expectedId:'disabled',limits:null})).rejects.toThrow('HTTP 409')
    await enable(site,null)
    expect(await read()).toMatchObject({state:'retired',steps:[{accepted:2},{retired:2}]})
    expect(await site.tools('flows:activate')).toEqual([])
    await enable(site,limits)
    await site.reopen()
    await site.tick()
    expect((await preview(site,revision_id)).blockers).toContain('retired')
    expect(site.marketing()).toHaveLength(2)
  })
})

test('[SURFACE-006] changes after enqueue fence the Worker across restart',async () => {
  const failures: unknown[] = []
  for (const change of ['Pause','Business Stop','revoked consent','revoked agent','policy change','withdrawal']) {
    // Each interruption gets its own installation, approval and pending queue.
    await test.step(change, () => interrupted(change)).catch(error => failures.push(error))
  }
  await test.step('Owner recovery after manager expiry',expiredManager).catch(error => failures.push(error))
  if (failures.length) throw new AggregateError(failures,'Queue interruption checks failed')
})

async function interrupted(change: string) {
  await newsletter([],async site=>{
    const args = await queued(site)
    const pending = async () => (await site.database('DB')).prepare(`SELECT count(*) pending FROM recipient_steps
      WHERE transport_disposition='queued' AND attempt_count=0`).first('pending')
    if (change==='Pause') await site.control('/agents/api/pause',{paused:true})
    if (change==='Business Stop') await site.stop()
    if (change==='revoked consent') await site.revokeConsent()
    if (change==='revoked agent') {
      const id = (await site.person('/agents/api/agents')).agents[0].id
      await site.control('/agents/api/agents/'+id+'/revoke')
    }
    if (change==='policy change') await site.policy([{id:'different',class:'*',do:'autonomous'}])
    if (change==='withdrawal') await enable(site,null)
    site.queues.release()
    await site.tick()
    await site.reopen()
    await site.tick()
    if (change!=='withdrawal') {
      // Wait for the actual queue consumer to record a native hold.
      // Immediate zero sends alone could mean the job had not run yet.
      const first = await (await site.database('DB')).prepare(`SELECT r.campaign_id
        FROM recipient_steps r JOIN welcome_nodes n ON n.revision_id=r.revision_id
        WHERE n.position=1`).first('campaign_id')
      await expect.poll(async ()=>(await site.owner(first)).results.steps[0].pauses,{timeout:20000})
        .toContainEqual(expect.objectContaining({reason:'agent-authority',resumedAt:null}))
    }
    expect(await pending()).toBe(change==='withdrawal'?0:2)
    if (change==='Pause') {
      expect(error(await start(site,args))).toBe('agents_paused')
      await site.control('/agents/api/pause',{paused:false})
      expect((await report(site,args.revision_id)).authority_current).toBe(true)
    } else if (change==='policy change' || change==='withdrawal') {
      expect((await report(site,args.revision_id)).authority_current).toBe(false)
    } else {
      expect(await site.status(activate,args,'flows:activate')).toBe(401)
    }
    if (change==='Business Stop' || change==='revoked consent') {
      const {revision_id} = args
      const read = () => site.api(settings+'?revision_id='+revision_id)
      expect(await read()).toMatchObject({state:'live',authority_current:false,steps:[{queued:1},{queued:1}]})
      expect(await site.api(settings,'POST',{revision_id,version:1,action:'retire'})).toMatchObject({state:'retired'})
      expect(await site.api(settings)).toMatchObject({hasSavedLimits:true,current:null})
      await enable(site,null)
      expect(await site.api(settings)).toMatchObject({hasSavedLimits:false,limits:null})
      await site.reopen()
      await site.tick()
      expect(await read()).toMatchObject({state:'retired',version:2,steps:[{retired:1},{retired:1}]})
      expect(await site.status(activate,args,'flows:activate')).toBe(401)
    }
    expect(site.marketing()).toHaveLength(0)
  })
}

test('[FLOW-010] moving a queued proof to a surviving contact cannot enroll the signup twice',async ()=>{
  await newsletter(['prior@example.test'],async site=>{
    const {revision_id} = await queued(site)
    const contact = async email => (await site.api('/api/contacts/search?address='+encodeURIComponent(email))).contacts[0].id
    await site.api('/api/contacts/merge','POST',{
      survivorContactId:await contact('prior@example.test'),mergedContactId:await contact('queued@example.test'),
    })
    await site.tick()
    const read = () => report(site,revision_id)
    expect(await read()).toMatchObject({waiting_confirmations:0,steps:[{enrolled:1},{enrolled:1}]})
    site.queues.release()
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({enrolled:1,skipped:1})
    expect(site.marketing()).toHaveLength(0)
  })
})
