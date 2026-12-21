import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { withWorkerBuilds } from './worker-builds'
import { error, fresh } from './agent-newsletter'
import { activate, control, enable, preview, report, start } from './welcome'

// Same synthetic D1, owner, installation and queue bindings throughout.
// Deliberately switch with paused work in the negative drill only.
test('[FLOW-010] retained rollback and return preserve native drafts, one receipt and the paused queue',async ()=>{
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (!previous) throw new Error('Set MANGO_PREVIOUS_DIST to the built pre-welcome Worker dist')
  await withWorkerBuilds(previous,async (site,upgrade,rollback)=>{
    const {starters} = await site.api('/api/flow-drafts/starters')
    const graph = starters.find(s=>s.id==='welcome').graph
    const drafts = () => site.api('/api/flow-drafts')
    const {revisionId:revision_id} = await site.api('/api/flow-drafts','POST',graph)
    const grants = 'flows:activate flows:pause flows:read flows:write'
    const names = async () => (await site.tools(grants)).map(t=>t.name)
    expect(await names()).toEqual([])
    await upgrade()
    expect((await drafts()).revisions[0].graph).toEqual(graph)
    await enable(site)
    expect(await names()).toContain(activate)
    const read = () => report(site,revision_id)
    const review = await preview(site,revision_id)
    expect(review.blockers).toEqual([])
    const args = {...review.activation,...fresh()}
    const receipt = (await start(site,args)).result.structuredContent
    expect(receipt.activated).toBe(true)
    await site.signup('before@example.test')
    await wait(650)
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({accepted:1})
    const [send] = site.marketing()
    expect(send.body.subject).toBe(graph.nodes[1].email.subject)
    site.queues.hold()
    await site.signup('held@example.test')
    await site.tick()
    expect(await control(site,revision_id,1)).toMatchObject({applied:true,state:'paused'})
    const expected = [{enrolled:2,accepted:1,queued:1},{enrolled:2,queued:2}]
    expect((await read()).steps).toMatchObject(expected)
    await rollback()
    expect(await names()).toEqual([])
    expect(error(await site.call(activate,args,'flows:activate'))).toBe('tool_not_found')
    expect((await drafts()).revisions[0].graph).toEqual(graph)
    site.queues.release()
    await site.tick()
    await site.notify(send,['processed','delivered'])
    await wait(1000)
    expect(site.marketing()).toHaveLength(1)
    await upgrade()
    expect((await start(site,args)).result.structuredContent).toEqual(receipt)
    expect(await read()).toMatchObject({state:'paused',version:2,steps:expected})
    expect(await control(site,revision_id,2,'retire')).toMatchObject({applied:true})
    await rollback()
    await site.tick()
    await site.notify(send,['delivered'])
    await upgrade()
    await site.tick()
    expect(await read()).toMatchObject({state:'retired',version:3,steps:[{accepted:1,delivered:1,retired:1},{retired:2}]})
    expect((await drafts()).revisions[0].graph).toEqual(graph)
    expect(site.marketing()).toHaveLength(1)
  })
})
