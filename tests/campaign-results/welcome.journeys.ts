import { test, expect } from '@playwright/test'
import { error, fresh, newsletter } from './agent-newsletter'

import { advance, control, enable, limits, preview, report, save, settings, start } from './welcome'

const hour = 3600000

// Move the synthetic activation origin while keeping the authorized duration.
async function elapsed(site, revision, hours, anchor=Date.now()) {
  const db = await site.database('DB')
  await db.prepare(`UPDATE welcome_runs SET started_at=?,ends_at=?+(ends_at-started_at) WHERE revision_id=?`)
    .bind(anchor-hours*hour,anchor-hours*hour,revision).run()
}

test('[FLOW-008][FLOW-010] a new confirmation receives both saved messages once across restart and duplicate events',async () => {
  await newsletter(['existing@example.test'],async site=>{
    await enable(site)
    const draft = await save(site)
    const { revision_id } = draft
    const read = () => report(site,revision_id)
    const saved = (await site.api('/api/flow-drafts')).revisions[0]
    expect(saved.id).toBe(revision_id)
    expect(saved.graph.nodes.map(n=>n.kind)).toEqual(['trigger','email','delay','email','exit'])
    const checked = await preview(site,revision_id)
    expect(checked.timing).toEqual({enrollment_hours:720,completion_hours:0,required_hours:36,
      cutoff_hours:684,last_handoff_hours:720,remaining_at_cutoff_hours:36})
    expect(checked.blockers).toEqual([])
    expect(checked.messages.map(m=>m.subject)).toEqual(['Welcome','Next steps'])
    expect(checked.messages[1].delay_hours).toBe(24)
    const args = {...checked.activation,...fresh()}
    const first = await start(site,args)
    expect(error(first)).toBeUndefined()
    expect(first.result.structuredContent).toMatchObject({activated:true,version:1,maximum_messages:8,maximum_usd_cents:48})
    expect((await start(site,args)).result.structuredContent).toEqual(first.result.structuredContent)
    expect(error(await start(site,{...args,max_contacts:1}))).toBe('idempotency_conflict')
    const audit = await site.person('/agents/api/audit?class=external')
    expect(audit.rows.filter(row=>row.outcome==='done')).toMatchObject([
      {operation_id:first.result.structuredContent.operation_id, resource:{kind:'flow-revision',id:revision_id}, approval:null},
    ])
    const activity = await site.api('/api/activity?object='+revision_id)
    expect(activity.entries.map(e=>[e.actorType,e.action])).toEqual([
      ['agent','welcome.activated'],['agent','flow-draft-saved'],
    ])
    expect(await read()).toMatchObject({state:'live',authority_current:true,steps:[{enrolled:0},{enrolled:0}]})
    await site.subscribe('unconfirmed@example.test')
    expect(site.edge.sends.some(send=>send.to==='unconfirmed@example.test')).toBe(true)
    await site.signup('new@example.test')
    const confirmation = site.edge.sends.at(-1).body.content.find(p=>p.type==='text/plain').value
    const replay = await site.request(confirmation.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0],{
      method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'confirm=true',
    })
    expect(replay.status).toBeLessThan(500)
    await replay.body?.cancel()
    await site.waitForHandoff()
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({enrolled:1,accepted:1})
    expect(site.marketing()).toHaveLength(1)
    const [welcome] = site.marketing()
    expect(welcome.to==='new@example.test').toBe(true)
    expect(welcome.body.tracking_settings).toMatchObject({click_tracking:{enable:false},open_tracking:{enable:false}})
    expect(welcome.body.content.some(part=>/data-mango-open-estimate|\/l\//.test(part.value))).toBe(false)
    expect(welcome.body.subject).toBe('Welcome')
    expect(welcome.body.content.every(part=>part.value.includes('Welcome to our garden.'))).toBe(true)
    const firstAt = await (await site.database('DB')).prepare('SELECT max(handed_off_at) at FROM recipient_steps').first('at')
    await elapsed(site,revision_id,684,firstAt)
    await site.notify(welcome,['processed','delivered'])
    await site.notify(welcome,['delivered'])
    await site.reopen()
    await site.tick()
    expect((await read()).steps).toMatchObject([{enrolled:1,accepted:1,delivered:1},{enrolled:1,queued:1,awaiting_prior:0}])
    expect(site.marketing()).toHaveLength(1)
    // Advance only synthetic storage timestamps. The Worker must still
    // discover, authorize, lease, render, send and reconcile the second step.
    const db = await site.database('DB')
    const gap = await db.prepare(`SELECT max(scheduled_at)-max(handed_off_at) gap FROM recipient_steps`).first()
    expect(gap.gap).toBe(86400000)
    const timing = await read()
    expect(timing.cutoff_at).toBe(firstAt)
    expect(timing.enrollment_remaining_ms).toBe(0)
    expect(timing.last_handoff_at).toBe(firstAt+36*hour)
    const child = await db.prepare('SELECT scheduled_at,send_by_at FROM recipient_steps ORDER BY scheduled_at DESC LIMIT 1').first()
    expect(child).toEqual({scheduled_at:timing.started_at+708*hour,send_by_at:timing.started_at+714*hour})
    await advance(site)
    await elapsed(site,revision_id,708,firstAt-1000)
    await site.signup('late@example.test')
    await site.waitForHandoff()
    const late = await read()
    expect(late.started_at+732*hour).toBeGreaterThan(late.last_handoff_at)
    expect(late.waiting_confirmations).toBe(0)
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[1],{timeout:20000}).toMatchObject({accepted:1})
    const follow = site.marketing()[1]
    expect(follow.body.subject).toBe('Next steps')
    expect(follow.body.content.every(part=>part.value.includes('Here are your planting tips.'))).toBe(true)
    await site.notify(follow,['delivered'])
    await site.notify(welcome,['processed'])
    await site.tick()
    expect(await read()).toMatchObject({steps:[{delivered:1},{delivered:1}],
      costs:[{facts:2,priced_subtotal_micros:null,unpriced:2,uncertain:0}]})
    expect(site.marketing().map(send=>send.to==='new@example.test')).toEqual([true,true])
    expect((await read()).steps).toMatchObject([{enrolled:1},{enrolled:1}])
    expect(await control(site,revision_id,1)).toMatchObject({applied:true,state:'paused',version:2})
  })

  await test.step('an explicit completion period permits a later first handoff and closes enrollment on time',async ()=>{
    await newsletter([],async site=>{
      const window = {enrollmentHours:720,completionHours:36}
      await enable(site,{...limits,window})
      const {revision_id} = await save(site)
      const read = () => report(site,revision_id)
      const checked = await preview(site,revision_id)
      expect(checked.timing).toMatchObject({required_hours:36,cutoff_hours:720,last_handoff_hours:756})
      expect(checked.maximum_usd_cents).toBe(48)
      const args = {...checked.activation,...fresh()}
      const receipt = (await start(site,args)).result.structuredContent
      expect(receipt).toMatchObject({activated:true,timing:checked.timing})
      await elapsed(site,revision_id,708)
      const owner = await site.api(settings)
      expect(owner.limits.window).toEqual(window)
      expect(owner.current.cutoff_at-owner.current.started_at).toBe(720*hour)
      expect(owner.current.last_handoff_at-owner.current.cutoff_at).toBe(36*hour)
      expect(owner.current.enrollment_remaining_ms).toBeGreaterThan(11*hour)
      await site.signup('inside@example.test')
      await site.waitForHandoff()
      await site.tick()
      await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({accepted:1})
      await site.tick()
      await site.signup('delayed@example.test')
      expect(await read()).toMatchObject({waiting_confirmations:1,stale_confirmations:0})
      await site.signup('boundary@example.test')
      const db = await site.database('DB')
      const boundary = await db.prepare('SELECT max(confirmed_at) at FROM consent_confirmations').first('at')
      await elapsed(site,revision_id,720,boundary)
      await site.reopen()
      await site.tick()
      expect(await read()).toMatchObject({cutoff_at:boundary,enrollment_remaining_ms:0,
        waiting_confirmations:1,stale_confirmations:1,steps:[{enrolled:1},{enrolled:1,queued:1}]})
      await control(site,revision_id,1)
      const resume = await preview(site,revision_id)
      expect(resume.current).toMatchObject({cutoff_at:boundary,last_handoff_at:boundary+36*hour,enrollment_remaining_ms:0})
      expect((await start(site,{...resume.activation,...fresh()})).result.structuredContent.activated).toBe(true)
      expect((await read()).ends_at).toBe(boundary+36*hour)
      await elapsed(site,revision_id,732)
      await advance(site)
      await site.tick()
      await expect.poll(async ()=>(await read()).steps[1],{timeout:20000}).toMatchObject({accepted:1})
      await elapsed(site,revision_id,756)
      await site.tick()
      await site.reopen()
      await site.tick()
      expect(await read()).toMatchObject({state:'retired',handoff_remaining_ms:0})
      expect((await start(site,args)).result.structuredContent).toEqual(receipt)
      expect(site.marketing().map(send=>send.to==='inside@example.test')).toEqual([true,true])
    })
  })
})
