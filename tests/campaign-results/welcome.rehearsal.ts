import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { withWorkerBuilds } from './worker-builds'
import { error, fresh } from './agent-newsletter'
import { formDesk, publication } from './form-journey'
import { activate, control, enable, preview, report, save, settings, start } from './welcome'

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

test('[FLOW-011][FORM-004] withdraw and retire the entire queue before returning to .35',async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (!previous) throw new Error('Supply the unmodified .35 dist')
  await withWorkerBuilds(previous,async (site,upgrade,rollback) => {
    const page = await formDesk(site)
    await page.tool('draft',page.create)
    await page.tool('publish',publication(await page.review()))
    await upgrade()
    await enable(site)
    const {revision_id} = await save(site)
    const args = {...(await preview(site,revision_id)).activation,...fresh()}
    expect((await start(site,args)).result.structuredContent.activated).toBe(true)
    site.queues.hold()
    const confirm = await page.capture('held@example.test')
    expect(await confirm()).toBe(200)
    await site.tick()
    expect((await report(site,revision_id)).steps).toMatchObject([{queued:1},{queued:1}])
    await site.revokeConsent()
    expect((await page.page()).status).toBe(404)
    const pages = '/api/audience/landing-pages'
    expect((await site.api(pages+'/'+page.create.slug,'DELETE')).unpublished).toBe(true)
    await enable(site,null)
    const closed = async () => {
      expect((await page.page()).status).toBe(404)
      expect((await site.api(pages)).pages).toMatchObject([{published:false}])
      const db = await site.database('DB')
      const rows = await db.prepare(`SELECT w.state,r.transport_disposition,r.skip_reason,r.attempt_count
        FROM welcome_runs w JOIN welcome_nodes n ON n.flow_id=w.revision_id
        JOIN recipient_steps r ON r.revision_id=n.revision_id WHERE w.revision_id=?`).bind(revision_id).all()
      const retired = {state:'retired',transport_disposition:'skipped',skip_reason:'campaign-cancelled',attempt_count:0}
      expect(rows.results).toEqual([retired,retired])
      expect(site.marketing()).toHaveLength(0)
    }
    await closed()
    site.queues.release()
    await site.tick()
    await rollback()
    await site.tick()
    await closed()
    await upgrade()
    await site.tick()
    expect(await site.status(activate,args,'flows:activate')).toBe(401)
    expect(await site.api(settings)).toMatchObject({limits:null,current:null})
    await closed()
  },{readers:[],challenge:true})
})
