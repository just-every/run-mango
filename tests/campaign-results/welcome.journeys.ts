import { test, expect } from '@playwright/test'
import { error, fresh, newsletter } from './agent-newsletter'

import { advance, control, enable, followLetter, ownerBrowser, preview, report, save, start } from './welcome'
import { trialAndWinBack } from './customer-flows'

const subscriptionTimes = async (site, email) => (await site.database('DB')).prepare(`SELECT c.email_status status,c.email_status_at at,
  a.channel_status address,a.channel_status_at addressAt FROM contacts c JOIN contact_email_addresses a ON a.contact_id=c.id WHERE a.email=?`).bind(email).first()
async function importReader(site, preset, email, name = 'Named again') {
  const {fingerprint} = await site.api('/api/audience/import-preview','POST',{files:[{name:preset+'.csv',preset,
    csv:`Email Address,First Name\n${email},${name}\n`}]})
  const {job} = await site.api('/api/audience/imports','POST',{fingerprint})
  expect(job.state).toBe('completed')
  return job
}

test('[FLOW-002][FLOW-007][FLOW-008][FLOW-010] a new confirmation, a trial and a cancelled customer each receive their saved messages once across restart and duplicate events',async ({page}) => {
  await test.step('a trial and a cancelled customer',() => trialAndWinBack(page))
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
    // The agent's weekly read tells these letters from an issue and gives them no send time.
    const {issues} = await site.tool('mango.newsletter.report',{limit:20},'reports:read')
    const letters = issues.filter(issue=>issue.flow)
    expect(letters).toHaveLength(2)
    for (const letter of letters) {
      expect(letter).toMatchObject({flow:'welcome',goes_to:expect.stringContaining('only to new people')})
      expect(letter).not.toHaveProperty('next_send_at')
    }
    // The owner looks at the desk. Nobody has joined, and the reader already on the list gets nothing.
    await site.tick()
    await ownerBrowser(page,site)
    await followLetter(page,site,'Garden · 1',{kind:'Welcome series',who:'Only to new people as they join',stop:'Delegate welcome sending'})
    expect(site.marketing()).toHaveLength(0)
    await page.getByRole('button',{name:'Pause series'}).click()
    await expect(page.getByRole('region',{name:'Pause and resume sending'})).toContainText('Nobody gets any letter of this series until you resume.')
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
    expect((await read()).steps).toMatchObject([{enrolled:0},{enrolled:0}])
    await page.getByRole('button',{name:'Resume series'}).click()
    await expect(page.getByRole('button',{name:'Pause series'})).toBeVisible()
    await page.goto('about:blank')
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
    // The owner imports a list that names this reader again, in the middle of the series.
    const since = await subscriptionTimes(site,'new@example.test')
    await importReader(site,'csv-subscribed','new@example.test')
    expect(await subscriptionTimes(site,'new@example.test')).toEqual(since)
    expect((await read()).steps).toMatchObject([{enrolled:1,accepted:1},{enrolled:1,queued:1,awaiting_prior:0}])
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
    // An opt-out in a list is a change and takes its own time. Naming the reader once more keeps that time,
    // and taking an import back leaves it too.
    const joined = await subscriptionTimes(site,'existing@example.test')
    await importReader(site,'csv-unsubscribed','existing@example.test')
    const left = await subscriptionTimes(site,'existing@example.test')
    expect(left).toMatchObject({status:'unsubscribed',address:'unsubscribed'})
    expect(left.at).toBeGreaterThan(joined.at)
    expect(left.addressAt).toBe(left.at)
    const again = await importReader(site,'csv-unsubscribed','existing@example.test','A later list')
    expect(await subscriptionTimes(site,'existing@example.test')).toEqual(left)
    expect((await site.api('/api/audience/imports/'+again.id+'/undo','POST',{})).job.state).toBe('undone')
    expect(await subscriptionTimes(site,'existing@example.test')).toEqual(left)
  })
})
