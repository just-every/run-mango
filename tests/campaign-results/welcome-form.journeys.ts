import { expect, test } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { fresh } from './agent-newsletter'
import { campaign, formDesk, publication, reference } from './form-journey'
import { advance, control, enable, messages, preview, report, save, start } from './welcome'

test('[FORM-004][FLOW-010] only an affirmative signup on the published page starts a welcome path', async () => {
  await campaign(async site => {
    const form = await formDesk(site)
    const page = await form.tool('draft',form.create)
    const reviewed = await form.review(), image = reviewed.image_sha256
    await form.tool('publish',publication(reviewed))
    const before = await form.capture('prior@example.test')
    expect(await before()).toBe(200)
    const delayed = await form.capture('prior-request@example.test')
    await enable(site)
    const creation = fresh()
    const draft = await save(site,creation)
    await site.reopen()
    expect(await save(site,creation)).toEqual(draft)
    const { revision_id } = draft
    const read = () => report(site,revision_id)
    const args = {...(await preview(site,revision_id)).activation,...fresh()}
    expect((await start(site,args)).result.structuredContent.activated).toBe(true)
    expect(await delayed()).toBe(200)
    const confirm = await form.capture('garden@example.test')
    expect(await confirm('GET')).toBe(200)
    await form.capture('pending@example.test')
    await site.tick()
    expect((await read()).steps).toMatchObject([{enrolled:0},{enrolled:0}])
    expect(await confirm()).toBe(200)
    expect(await confirm()).toBe(410)
    expect(await form.measure(page)).toMatchObject({captures:4,confirmed_signups:3,pending:1})
    await wait(650)
    await site.tick()
    await expect.poll(async () => (await read()).steps[0],{timeout:20000}).toMatchObject({enrolled:1,accepted:1})
    await form.tool('remove',{...reference(page),...fresh()})
    expect((await form.page()).status).toBe(404)
    await site.reopen()
    await site.tick()
    expect((await read()).steps[1]).toMatchObject({enrolled:1,queued:1,awaiting_prior:0})
    await advance(site)
    await site.tick()
    await expect.poll(async () => (await read()).steps[1],{timeout:20000}).toMatchObject({accepted:1})
    for (const send of site.marketing()) {
      expect(send.to === 'garden@example.test').toBe(true)
      await site.notify(send,['delivered','processed'])
    }
    await site.tick()
    expect(site.marketing().map(send => send.body.subject)).toEqual(messages.map(m => m.subject))
    expect((await read()).steps).toMatchObject([{enrolled:1,delivered:1},{enrolled:1,delivered:1}])
    // A page the owner published, such as one with a free download, welcomes its readers too.
    const planner = new FormData()
    for (const [name, value] of Object.entries({slug:'free-planner',template:'event',title:'Free planner',
      description:'A planner and our letter.',privacyUrl:form.create.privacy_url,imageSha256:image})) planner.set(name,String(value))
    const published = await site.ownerForm('/api/audience/landing-pages',planner)
    expect(published.status).toBe(201)
    await published.body?.cancel()
    expect(await (await (await formDesk(site,'free-planner')).capture('planner@example.test'))()).toBe(200)
    await wait(650)
    await site.tick()
    await expect.poll(async () => (await read()).steps[0],{timeout:20000}).toMatchObject({enrolled:2,accepted:2})
    expect(await control(site,revision_id,1,'retire')).toMatchObject({applied:true})
  })
})
