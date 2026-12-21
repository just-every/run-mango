import { test, expect } from '@playwright/test'
import { withWorkerBuilds } from './worker-builds'
import { automatic, formDesk, names, publication, scopes } from './form-journey'

test('[FORM-004][SURFACE-006] a Worker return cannot reopen retired intake or erase a confirmed signup', async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (!previous) throw new Error('Set MANGO_PREVIOUS_DIST to the unmodified starting Worker dist')
  await withWorkerBuilds(previous, async (site, upgrade, rollback) => {
    const desk = await formDesk(site)
    const tools = async () => (await site.tools(scopes.publish)).map(item => item.name)
    expect(await tools()).toEqual([])
    await upgrade()
    expect(await tools()).toEqual([names.publish])
    await site.policy([automatic,{id:'check',class:'external',do:'review'}])
    const draft = await desk.tool('draft',desk.create)
    const args = publication(await desk.review())
    const published = await desk.call('publish',args)
    const review = published.result._meta['com.runeditrun/review'].id
    const confirm = await desk.capture('spring@example.test')
    expect(await confirm()).toBe(200)
    const confirmations = site.edge.sends.length
    const undo = () => site.control('/agents/api/reviews/' + review + '/undo')
    expect((await undo()).review.state).toBe('undone')
    const closed = async () => {
      expect((await desk.page()).status).toBe(404)
      expect((await site.api('/api/audience/landing-pages')).pages).toMatchObject([{slug:desk.create.slug,published:false}])
      const reviews = await site.person('/agents/api/reviews')
      expect(reviews.reviews.some(row => row.id === review && row.state === 'undone')).toBe(true)
      expect(await confirm()).toBe(410)
      expect(site.edge.sends.length).toBe(confirmations)
    }
    await closed()
    await rollback()
    expect(await tools()).toEqual([])
    await closed()
    await upgrade()
    await closed()
    expect(await desk.tool('publish',args)).toEqual(published.result.structuredContent)
    expect(await desk.review()).toMatchObject({state:'retired',public_url:null})
    expect(await desk.measure(draft)).toMatchObject({captures:1,confirmed_signups:1})
    expect((await desk.page()).status).toBe(404)
  }, { readers:[], challenge:true })
})
