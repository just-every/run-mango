import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { withWorkerBuilds } from './worker-builds'
import { error, fresh } from './agent-newsletter'
import { formDesk, publication } from './form-journey'
import { activate, control, enable, limits, preview, report, save, settings, start } from './welcome'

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

// This adjacent build already has 0127 and can send welcome mail. It is
// distinct from the pre-welcome Worker used by both .35 rehearsals above.
const parent = process.env.MANGO_WINDOW_PARENT_DIST
if (parent) test('[FLOW-011] adjacent return retains deadlines, retirement and revoked access',async ({page})=>{
  await withWorkerBuilds(parent,async (site,upgrade,rollback)=>{
    await enable(site)
    const {revision_id} = await save(site)
    const read = () => report(site,revision_id)
    const args = {...(await preview(site,revision_id)).activation,...fresh()}
    const receipt = (await start(site,args)).result.structuredContent
    expect(receipt.activated).toBe(true)
    await site.signup('retained@example.test')
    await site.waitForHandoff()
    await site.tick()
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({accepted:1})
    await site.tick()
    expect(await control(site,revision_id,1)).toMatchObject({state:'paused'})
    const {started_at,ends_at} = await read()
    const deadlines = async () => (await (await site.database('DB')).prepare(
      'SELECT id,scheduled_at,send_by_at,reconcile_until,idempotency_key FROM recipient_steps ORDER BY id').all()).results
    const original = await deadlines()
    expect(original).toHaveLength(2)
    await upgrade()
    expect((await start(site,args)).result.structuredContent).toEqual(receipt)
    const resume = await preview(site,revision_id)
    expect(resume.blockers).toEqual([])
    // Forward local Chromium GETs to the built Worker with the native test
    // owner session. No external navigation or application responses here.
    await page.route('**/*',async route=>{
      const request = route.request(), url = new URL(request.url())
      if (url.origin!==site.origin || request.method()!=='GET') return route.abort()
      const response = await site.read(url.pathname+url.search)
      const headers = Object.fromEntries(response.headers)
      delete headers['content-encoding']
      delete headers['content-length']
      await route.fulfill({status:response.status,headers,body:Buffer.from(await response.arrayBuffer())})
    })
    await page.goto(site.origin+'/app/flows')
    await page.getByText('Delegate welcome sending',{exact:true}).click()
    await page.getByLabel('Saved revision').selectOption(revision_id)
    await expect(page.getByText(/Enrollment cutoff/)).toContainText(new Date(ends_at).toISOString())
    const canvas = page.getByText(/Canvas timing/)
    await expect(canvas).toContainText('Enroll before hour 684. Last handoff before hour 720.')
    await page.getByLabel('Additional hours authorized for completion only').fill('36')
    await expect(canvas).toContainText('Enroll before hour 720. Last handoff before hour 756.')
    await page.getByLabel('Enrollment hours from activation').fill('48')
    await expect(canvas).toContainText('Enroll before hour 48. Last handoff before hour 84.')
    await page.close()
    expect(resume.current).toMatchObject({cutoff_at:started_at+684*3600000,last_handoff_at:ends_at})
    expect((await start(site,{...resume.activation,...fresh()})).result.structuredContent.activated).toBe(true)
    expect(await deadlines()).toEqual(original)
    expect(await read()).toMatchObject({started_at,ends_at,version:3})
    await enable(site,{...limits,window:{enrollmentHours:48,completionHours:36}})
    expect(await read()).toMatchObject({state:'retired',steps:[{accepted:1},{retired:1}]})
    const next = await save(site)
    const request = {...(await preview(site,next.revision_id)).activation,...fresh()}
    expect((await start(site,request)).result.structuredContent.activated).toBe(true)
    await site.tick()
    expect((await report(site,next.revision_id)).steps).toMatchObject([{enrolled:0},{enrolled:0}])
    await enable(site,null)
    await site.revokeConsent()
    const isolated = async () => {
      await site.tick()
      expect(await site.status(activate,request,'flows:activate')).toBe(401)
      expect(await site.api(settings)).toMatchObject({limits:null,current:null})
      expect(await deadlines()).toEqual(original)
      expect(site.marketing()).toHaveLength(1)
      const db = await site.database('DB')
      expect(await db.prepare("SELECT count(*) n FROM welcome_runs WHERE state='retired'").first('n')).toBe(2)
      expect((await db.prepare('SELECT * FROM pragma_foreign_key_check').all()).results).toEqual([])
    }
    await isolated()
    await rollback()
    await isolated()
    await upgrade()
    await isolated()
  },{readers:[]})

  // Reproduce the old admission at 708h on the actual parent. The child
  // cannot be scheduled inside the retained deadline, even after upgrade.
  await withWorkerBuilds(parent,async (site,upgrade)=>{
    await enable(site)
    const {revision_id} = await save(site)
    const args = {...(await preview(site,revision_id)).activation,...fresh()}
    expect((await start(site,args)).result.structuredContent.activated).toBe(true)
    const hour = 3600000
    const origin = Date.now()-708*hour
    const db = await site.database('DB')
    await db.prepare('UPDATE welcome_runs SET started_at=?,ends_at=? WHERE revision_id=?')
      .bind(origin,origin+720*hour,revision_id).run()
    await site.signup('old-late@example.test')
    await site.waitForHandoff()
    await site.tick()
    const read = () => report(site,revision_id)
    await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({accepted:1})
    expect((await read()).steps[1]).toMatchObject({enrolled:1,awaiting_prior:1})
    await upgrade()
    await site.tick()
    const child = await (await site.database('DB')).prepare(`SELECT r.scheduled_at,r.send_by_at
      FROM recipient_steps r JOIN welcome_nodes n ON n.revision_id=r.revision_id WHERE n.position=2`).first()
    expect(child.scheduled_at).toBeGreaterThanOrEqual(origin+732*hour)
    expect(child.send_by_at).toBe(origin+720*hour)
    expect((await read()).steps[1]).toMatchObject({expired:1,skipped:1,queued:0})
    await site.signup('new-late@example.test')
    await site.reopen()
    await site.tick()
    expect((await read()).steps).toMatchObject([{enrolled:1},{enrolled:1,expired:1}])
    expect(site.marketing()).toHaveLength(1)
    await enable(site,null)
  },{readers:[]})
})
