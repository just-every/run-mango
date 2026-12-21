import { expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { error, fresh, newsletter } from './agent-newsletter'
import { withWorkerBuilds } from './worker-builds'
import { activate, enable, limits, pause, preview, save, settings } from './welcome'

const scopes = 'flows:write flows:read flows:activate flows:pause'
const inspect = 'mango.flows.report'

// The paired Business door accepts at most 900 seconds per access token.
// Let the original signed token actually expire. Keep the policy live.
async function recover(site, upgrade?, rollback?) {
  await enable(site)
  await site.policy([{id:'all',class:'*',do:'autonomous'},{id:'watch',class:'external',do:'review'}])
  const {revision_id} = await save(site)
  const args = {...(await preview(site,revision_id)).activation,...fresh()}
  const now = Math.floor(Date.now()/1000)
  const day = await site.delegate(scopes,{exp:now+86400})
  expect((await day(inspect,{revision_id})).status).toBe(401)
  const exp = now+10
  const original = await site.delegate(scopes,{exp})
  const activation = (await original(activate,args)).result
  const receipt = activation.structuredContent
  expect(receipt).toMatchObject({activated:true,version:1,delivery:'awaiting_review'})
  const review = '/agents/api/reviews/'+activation._meta['com.runeditrun/review'].id
  site.queues.hold()
  await site.signup('expiry@example.test')
  await site.tick()
  expect((await original(inspect,{revision_id})).result.structuredContent).toMatchObject({
    review_state:'open',authority_current:false,waiting_confirmations:1,steps:[{enrolled:0},{enrolled:0}],
  })
  await site.control(review+'/reviewed')
  await site.tick()
  const before = (await original(inspect,{revision_id})).result.structuredContent
  expect(before).toMatchObject({authority_current:true,review_state:'reviewed',operation_id:receipt.operation_id})
  expect(before.steps).toMatchObject([{queued:1},{queued:1}])
  expect(before.ends_at-before.started_at).toBe(30*86400000)
  await wait(Math.max(0,exp*1000-Date.now()+100))
  if (upgrade) await upgrade()
  else await site.reopen()
  const stop = {revision_id,version:1,action:'pause',...fresh()}
  expect((await original(inspect,{revision_id})).status).toBe(401)
  expect((await original(pause,stop)).status).toBe(401)
  const renewed = await site.delegate(scopes,{consent:crypto.randomUUID()})
  expect((await renewed(inspect,{revision_id})).result.structuredContent).toEqual(before)
  // The historical receipt is still a receipt. It cannot transfer control.
  expect((await renewed(activate,args)).result.structuredContent).toEqual(receipt)
  for (const action of ['pause','retire']) {
    const answer = await renewed(pause,{...stop,action,...fresh()})
    expect(answer.result.structuredContent).toMatchObject({applied:false})
  }

  const locate = () => site.api(settings)
  const current = (await locate()).current
  expect(current).toEqual({revision_id,state:'live',version:1})
  const path = settings+'?revision_id='+current.revision_id
  const read = () => site.api(path)
  const act = (action:string,version:number) => site.api(settings,'POST',{revision_id,version,action})
  const privateRead = await site.request(site.origin+path)
  expect(privateRead.status).toBe(401)
  await privateRead.body?.cancel()
  const anonymous = await site.request(site.origin+settings,{method:'POST',body:JSON.stringify({revision_id,version:1,action:'retire'}),
    headers:{Origin:site.origin,'Content-Type':'application/json'}})
  expect(anonymous.status).toBe(401)
  await anonymous.body?.cancel()
  await expect(act('resume',1)).rejects.toThrow('HTTP 400')
  await expect(act('retire',2)).rejects.toThrow('HTTP 409')
  expect(await read()).toEqual(before)
  expect(JSON.stringify(before)).not.toMatch(/@|consent|token|credential|destination|provider_reason/i)

  // Expiry did not retire the decision. Stop while the edge holds its reply.
  const release = site.edge.behavior.holdMarketingResponse()
  try {
    const arrived = site.edge.behavior.nextMarketingRequest()
    site.queues.release()
    await site.tick()
    await arrived
    expect(await act('pause',1)).toEqual({revision_id,state:'paused',version:2})
    expect(await read()).toMatchObject({authority_current:false,steps:[{handoff_unknown:1},{queued:1}]})
  } finally {
    release()
  }
  await expect.poll(async ()=>(await read()).steps[0],{timeout:20000}).toMatchObject({accepted:1})
  await site.reopen()
  const checked = (await renewed('mango.flows.preview',{revision_id,max_contacts:4,tracking_enabled:false})).result.structuredContent
  expect(checked.blockers).toEqual([])
  expect(error(await renewed(activate,{...checked.activation,...fresh()}))).toBe('approval_evidence_changed')
  await site.signup('paused@example.test')
  await site.tick()
  expect(await read()).toMatchObject({waiting_confirmations:1,steps:[{enrolled:1},{enrolled:1}]})
  await expect(act('retire',1)).rejects.toThrow('HTTP 409')
  expect(await read()).toMatchObject({state:'paused',version:2,operation_id:receipt.operation_id,ends_at:before.ends_at})
  expect(await act('retire',2)).toEqual({revision_id,state:'retired',version:3})
  await expect(act('retire',2)).rejects.toThrow('HTTP 409')
  expect(await locate()).toMatchObject({limits,current:null,lastRetired:{revision_id}})
  const activity = await site.api('/api/activity?object='+revision_id)
  expect(activity.entries.map(e=>[e.actorType,e.action])).toEqual([
    ['operator','welcome.retired'],['operator','welcome.paused'],['agent','welcome.activated'],['agent','flow-draft-saved'],
  ])
  await enable(site,null)
  expect(await locate()).toMatchObject({current:null,hasSavedLimits:false})
  expect(await read()).toMatchObject({state:'retired',steps:[
    {queued:0,handoff_unknown:0,accepted:1},{queued:0,handoff_unknown:0,retired:1},
  ]})
  if (rollback) await rollback()
  expect(await locate()).toMatchObject({current:null,limits:null})
  await site.tick()
  const [send] = site.marketing()
  await site.notify(send,['processed','delivered','spamreport'])
  expect((await renewed(inspect,{revision_id})).result.structuredContent).toMatchObject({
    state:'retired',version:3,operation_id:receipt.operation_id,steps:[{delivered:1,complained:1},{retired:1}],
  })
  if (upgrade) await upgrade()
  else await site.reopen()
  await site.notify(send,['delivered'])
  await site.tick()
  expect(await locate()).toMatchObject({limits:null,current:null})
  expect(await read()).toMatchObject({state:'retired',version:3,operation_id:receipt.operation_id,
    review_state:'reviewed',ends_at:before.ends_at,steps:[{queued:0,accepted:1,delivered:1,complained:1},{queued:0,retired:1}]})
  expect(site.marketing()).toHaveLength(1)
  expect((await original(inspect,{revision_id})).status).toBe(401)
  expect((await renewed(inspect,{revision_id})).result.structuredContent).toEqual(await read())
}

export async function expiredManager() {
  const parent = process.env.MANGO_WELCOME_PARENT_DIST
  if (parent) await withWorkerBuilds(parent,recover,{readers:[]})
  else await newsletter([],recover)
}
