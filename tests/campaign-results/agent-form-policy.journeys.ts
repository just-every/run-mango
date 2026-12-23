import { createHash } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { sender } from '../go-live/harness'
import { error, fresh, independentSteps } from './agent-newsletter'
import { signupFormOnWebsite } from './agent-signup-form'
import { approval, automatic, campaign, formDesk, names, publication, reference, scopes } from './form-journey'

test('[SURFACE-002][SURFACE-005] exact approval, policy limits, stale copy and competing publication', async ({ page: website }) => {
  await campaign(async site => {
    const desk = await formDesk(site)
    const { create, review, tool, call, page } = desk
    const draft = await tool('draft',create)
    const current = await review()
    const request = async () => call('publish',publication(current))
    await site.policy([automatic,{id:'deny',class:'external',do:'blocked'}])
    expect(error(await request())).toBe('policy_blocked')
    await site.policy([automatic],{spend:{caps:[{seed:'mango',specialist:'marketing',microusd_per_day:1}]}})
    expect(error(await request())).toBe('spend_caps_not_enforced')
    await site.policy([automatic,{id:'watch',class:'external',do:'review'}],{reviewers:['role:editor']})
    expect(error(await request())).toBe('invalid_arguments')
    await site.policy([automatic,approval])
    const held = await request()
    expect(held.result.resultType).toBe('input_required')
    // The person sees the picture itself, from this tool. Nobody else does.
    const picture = '/agents/approvals/' + held.result._meta['com.runeditrun/approval'].id + '/picture'
    expect(await (await site.read(picture.replace('/picture',''))).text()).toContain('<img src="' + picture + '"')
    const shown = await site.read(picture)
    expect(createHash('sha256').update(Buffer.from(await shown.arrayBuffer())).digest('hex')).toBe(current.image_sha256)
    const stranger = await site.request(site.origin + picture)
    await stranger.body?.cancel()
    expect(stranger.status).toBe(404)
    expect((await page()).status).toBe(404)
    const changed = await desk.revise(draft)
    expect((await site.decide(held)).body.approval).toMatchObject({state:'refused',code:'approval_evidence_changed'})
    const exact = await review()
    await site.api('/api/settings/sender','PUT',{...sender,displayName:'Different sender'})
    expect(error(await call('publish',publication(exact)))).toBe('approval_evidence_changed')
    await site.api('/api/settings/sender','PUT',{...sender,physicalAddress:''})
    expect((await review()).blockers).toContain('sender_not_configured')
    expect((await page()).status).toBe(404)
    await site.api('/api/settings/sender','PUT',sender)
    const args = publication(await review())
    const pending = await call('publish',args)
    await site.reopen()
    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    const approved = await call('publish',args)
    expect(approved.result.structuredContent).toMatchObject({...reference(changed),public_url:desk.pageUrl})
    const receipt = 'com.runeditrun/receipt'
    expect(approved.result._meta[receipt].approval_id).toBe(pending.result._meta['com.runeditrun/approval'].id)
    expect((await call('publish',args)).result._meta[receipt].id).toBe(approved.result._meta[receipt].id)
    expect((await page()).status).toBe(200)
    await site.policy([automatic])
    expect((await review()).state).toBe('held')
    expect((await site.api('/api/audience/landing-pages')).pages[0].held).toBe(true)
    // The visitor and a search engine read that the page is closed for now. The agent reads which page, why and the way back.
    const closed = await page()
    expect([closed.status,closed.headers.get('Retry-After')]).toEqual([503,'3600'])
    expect(await closed.text()).toContain('Closed for the moment')
    const heldPages = async () => {
      const setup = await site.tool('mango.setup.status',{},'setup:read')
      return [setup.mail.signup_pages,setup.held_signup_pages]
    }
    expect(await heldPages()).toEqual(['held',[expect.objectContaining({form_id:changed.form_id,slug:create.slug,reason:'policy_changed',
      next:expect.stringContaining('mango.forms.publish')})]])
    await desk.revise(changed,'June at the farm')
    const latest = await review()
    const race = await Promise.all([call('publish',publication(latest)),call('publish',publication(latest))])
    expect(race.filter(answer => answer.result.structuredContent?.published_at).length).toBe(1)
    expect(race.map(error)).toContain('approval_evidence_changed')
    expect((await desk.info()).page.title).toBe(latest.title)
    expect(await heldPages()).toEqual(['ready',[]])
    const staff = new FormData()
    for (const [name, value] of Object.entries({slug:'staff-only',template:'event',title:'Staff event',
      description:'A staff page.',privacyUrl:create.privacy_url,imageSha256:latest.image_sha256})) staff.set(name,String(value))
    const created = await site.ownerForm('/api/audience/landing-pages',staff)
    expect(created.status).toBe(201)
    await created.body?.cancel()
    expect(error(await call('review',{list:'newsletter',slug:'staff-only'}))).toBe('approval_evidence_changed')
    await site.control('/agents/api/pause',{paused:true})
    expect((await page()).status).toBe(503)
    const staffPage = await formDesk(site,'staff-only')
    expect((await staffPage.page()).status).toBe(200)
    await site.control('/agents/api/pause',{paused:false})
    await site.api('/api/audience/landing-pages/' + create.slug,'DELETE')
    expect((await review()).state).toBe('retired')
    expect((await page()).status).toBe(404)
    expect(error(await call('draft',{...create,...fresh()}))).toBe('approval_evidence_changed')
    await signupFormOnWebsite(site,website)
  })
})

test('[SURFACE-006] review preserves exact undo after restart and cannot retire a newer publication', async () => {
  await campaign(async site => {
    const desk = await formDesk(site)
    await site.policy([automatic,{id:'watch',class:'external',do:'review'}])
    await desk.tool('draft',desk.create)
    const publish = async () => {
      const answer = await desk.call('publish',publication(await desk.review()))
      expect(answer.decision.disposition).toBe('review')
      return '/agents/api/reviews/' + answer.result._meta['com.runeditrun/review'].id
    }
    const first = await publish()
    expect((await desk.page()).status).toBe(200)
    await desk.revise(await desk.review())
    const current = await publish()
    await site.reopen()
    await site.control(first + '/undo',{},409)
    expect((await desk.page()).status).toBe(200)
    await site.control(current + '/flag')
    expect((await desk.page()).status).toBe(404)
    await site.control(current + '/undo')
    await site.reopen()
    expect((await site.control(current + '/undo')).review.state).toBe('undone')
    expect((await desk.review()).state).toBe('retired')
    expect((await desk.page()).status).toBe(404)
  })
})

test('[SURFACE-006] Pause, resume and Business Stop, consent withdrawal or agent retirement close intake and stop replay', async () => {
  const changes = ['Business Stop','consent withdrawal','agent retirement']
  await independentSteps(changes.map(change => [change, () => verifyClosure(change)]))
})

async function verifyClosure(change: string) {
  await campaign(async site => {
    const desk = await formDesk(site)
    await desk.tool('draft',desk.create)
    const form = await desk.review()
    const args = publication(form)
    await desk.tool('publish',args)
    const {disclosure} = (await desk.info()).info
    await site.control('/agents/api/pause',{paused:true})
    expect(error(await desk.call('publish',args))).toBe('agents_paused')
    // A pause ends again. The three changes below do not, so they stay a 404.
    expect((await desk.page()).status).toBe(503)
    expect(await desk.submit('paused@example.test',disclosure)).toBe(503)
    await site.control('/agents/api/pause',{paused:false})
    expect((await desk.page()).status).toBe(200)
    if (change === 'Business Stop') await site.stop()
    else if (change === 'consent withdrawal') await site.revokeConsent()
    else {
      const {agents} = await site.person('/agents/api/agents')
      await site.control('/agents/api/agents/' + agents[0].id + '/revoke')
    }
    await site.reopen()
    expect(await site.status(names.publish,args,scopes.publish)).toBe(401)
    expect((await desk.page()).status).toBe(404)
    expect(await desk.submit('stopped@example.test',disclosure)).toBe(404)
    expect((await site.api('/api/audience/landing-pages/' + form.slug,'DELETE')).unpublished).toBe(true)
    expect((await site.api('/api/audience/landing-pages')).pages[0].published).toBe(false)
  })
}

test('[SURFACE-005] withdrawal closes a held publication and its original retry', async () => {
  await campaign(async site => {
    const desk = await formDesk(site)
    await desk.tool('draft',desk.create)
    await site.policy([automatic,approval])
    const args = publication(await desk.review())
    const held = await desk.call('publish',args)
    expect(held.result.resultType).toBe('input_required')
    expect(held.result.structuredContent).toBeUndefined()
    expect(held.result._meta['com.runeditrun/receipt']).toBeUndefined()
    expect(held.decision.classes.map(item => item.facts)).toEqual([{},{},{}])
    await site.revokeConsent()
    await site.reopen()
    expect((await site.decide(held)).body.approval).toMatchObject({state:'refused',code:'approval_authority_lost'})
    expect(await site.status(names.publish,args,scopes.publish)).toBe(401)
    expect((await desk.page()).status).toBe(404)
    expect((await site.api('/api/audience/landing-pages')).pages).toEqual([])
  })
})
