import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { error, fresh, newsletter } from './agent-newsletter'

import { advance, control, enable, preview, report, save, start } from './welcome'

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
    const {disclosure} = await site.api('/subscribe/info')
    const {receipt} = await site.api('/subscribe/info','POST',{embedded:false,medium:'social'})
    await site.api('/subscribe','POST',{email:'unconfirmed@example.test',consent:true,disclosure,formReceipt:receipt})
    expect(site.edge.sends.some(send=>send.to==='unconfirmed@example.test')).toBe(true)
    await site.signup('new@example.test')
    const confirmation = site.edge.sends.at(-1).body.content.find(p=>p.type==='text/plain').value
    const replay = await site.request(confirmation.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0],{
      method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'confirm=true',
    })
    expect(replay.status).toBeLessThan(500)
    await replay.body?.cancel()
    await wait(650)
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({enrolled:1,accepted:1})
    expect(site.marketing()).toHaveLength(1)
    const [welcome] = site.marketing()
    expect(welcome.to==='new@example.test').toBe(true)
    expect(welcome.body.tracking_settings).toMatchObject({click_tracking:{enable:false},open_tracking:{enable:false}})
    expect(welcome.body.content.some(part=>/data-mango-open-estimate|\/l\//.test(part.value))).toBe(false)
    expect(welcome.body.subject).toBe('Welcome')
    expect(welcome.body.content.every(part=>part.value.includes('Welcome to our garden.'))).toBe(true)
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
    await advance(site)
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
    expect(await control(site,revision_id,1)).toMatchObject({applied:true,state:'paused',version:2})
  })
})
