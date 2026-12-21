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
    await site.optOut('spring@example.test')
    const { info: { disclosure }, page: { imageUrl } } = await desk.info()
    const confirmations = site.edge.sends.length
    const undo = () => site.control('/agents/api/reviews/' + review + '/undo')
    expect((await undo()).review.state).toBe('undone')
    const closed = async () => {
      await checkClosed(site, desk, disclosure)
      expect((await site.request(imageUrl)).status).toBe(200)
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
    expect(await desk.measure(draft)).toMatchObject({captures:1,confirmed_signups:1,opted_out:1})
    expect((await desk.page()).status).toBe(404)
  }, { readers:[], challenge:true })
})

async function checkClosed(site, desk, disclosure) {
  expect((await desk.page()).status).toBe(404)
  expect((await site.request(desk.pageUrl + '/info')).status).toBe(404)
  expect(await desk.submit('late@example.test',disclosure)).toBe(404)
}

test('[FORM-004][SURFACE-006] withdraw delegation and retire held pages before .34 serves traffic', async () => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (!previous) throw new Error('Supply the unmodified .34 dist')
  await withWorkerBuilds(previous, async (site, upgrade, rollback) => {
    await upgrade()
    const desk = await formDesk(site)
    await desk.tool('draft',desk.create)
    const args = publication(await desk.review())
    await desk.tool('publish',args)
    const { disclosure } = (await desk.info()).info
    const sends = site.edge.sends.length
    await site.revokeConsent()
    await checkClosed(site, desk, disclosure)
    const path = '/api/audience/landing-pages'
    expect((await site.api(path)).pages).toMatchObject([{held:true,published:true}])
    expect((await site.api(path + '/' + desk.create.slug,'DELETE')).unpublished).toBe(true)
    const retired = async () => {
      expect((await site.api(path)).pages).toMatchObject([{slug:desk.create.slug,published:false}])
      await checkClosed(site, desk, disclosure)
      expect(site.edge.sends.length).toBe(sends)
    }
    await retired()
    await rollback()
    await retired()
    await upgrade()
    expect(await site.status(names.publish,args,scopes.publish)).toBe(401)
    await retired()
  }, { readers:[], challenge:true })
})
