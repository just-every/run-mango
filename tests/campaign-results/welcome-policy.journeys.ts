import { test, expect } from '@playwright/test'
import { fresh, error, newsletter } from './agent-newsletter'
import { activate, control, enable, preview, report, save, start } from './welcome'

const automatic = {id:'all',class:'*',do:'autonomous'}
const sign = {id:'sign',class:'money',do:'approval',approver:['sponsor'],wait:'PT1H'}

test('[FLOW-008][SURFACE-005] scoped review binds sender, graph, price, tracking and the complete exposure',async () => {
  await newsletter([],async site=>{
    const discover = async () => (await site.tools('flows:activate')).map(t=>t.name)
    expect(await discover()).toEqual([])
    await enable(site)
    expect(await discover()).toEqual([activate])
    expect((await site.tools('campaigns:send campaigns:delegate campaigns:write reports:read'))
      .some(t=>t.name.startsWith('mango.flows.'))).toBe(false)
    const original = await save(site)
    const checked = await preview(site,original.revision_id)
    const args = {...checked.activation,...fresh()}
    expect(await site.status(activate,args,'campaigns:send flows:write')).toBe(403)
    const foreign = (tool,input,scope) => site.otherAgent('mango.flows.'+tool,input,'flows:'+scope)
    const { revision_id, draft_stamp } = original
    expect(error(await foreign('preview',{revision_id,max_contacts:4,tracking_enabled:false},'read'))).toBe('approval_evidence_changed')
    expect(error(await foreign('draft',{name:'Other',previous_id:revision_id,draft_stamp,...fresh()},'write'))).toBe('approval_evidence_changed')
    expect(error(await foreign('activate',args,'activate'))).toBe('approval_evidence_changed')
    const other = await save(site)
    expect(error(await start(site,{...args,revision_id:other.revision_id,...fresh()}))).toBe('approval_evidence_changed')
    expect(error(await start(site,{...args,max_contacts:1,...fresh()}))).toBe('approval_evidence_changed')
    const tooMany = await preview(site,other.revision_id,{max_contacts:7})
    expect((await start(site,{...tooMany.activation,...fresh()})).result.structuredContent.blockers).toContain('contact_limit')
    await site.api('/api/settings/campaign-approval','PUT',{enabled:true})
    expect(await discover()).toEqual([])
    expect((await start(site,{...args,...fresh()})).result.structuredContent.blockers).toContain('campaign.separate-approval')
    await site.api('/api/settings/campaign-approval','PUT',{enabled:false})
    await site.policy([automatic,{id:'deny',class:'money',do:'blocked'}])
    expect(error(await start(site,{...args,...fresh()}))).toBe('policy_blocked')
    await site.policy([automatic],{spend:{caps:[{seed:'mango',specialist:'marketing',microusd_per_day:1}]}})
    expect(error(await start(site,{...args,...fresh()}))).toBe('spend_caps_not_enforced')
    await site.policy([automatic,sign])
    const pending = await start(site,args)
    expect(pending.result.resultType).toBe('input_required')
    expect((await report(site,original.revision_id)).pending_approvals).toBe(1)
    const revised = await save(site,{previous_id:original.revision_id,draft_stamp:original.draft_stamp,name:'Revised'})
    expect((await site.decide(pending)).body.approval).toMatchObject({state:'refused',code:'approval_evidence_changed'})
    const next = await preview(site,revised.revision_id)
    await site.api('/api/insights/open-tracking','PUT',{enabled:true})
    expect(error(await start(site,{...next.activation,...fresh()}))).toBe('approval_evidence_changed')
    const current = await preview(site,revised.revision_id)
    expect(current.open_estimates).toBe(true)
    const request = {...current.activation,...fresh()}
    const held = await start(site,request)
    expect(held.result.resultType).toBe('input_required')
    expect(held.result.structuredContent).toBeUndefined()
    expect(held.decision.classes.every(item=>Object.keys(item.facts).length===0)).toBe(true)
    const id = held.result._meta['com.runeditrun/approval'].id
    const {approval} = await site.person('/agents/api/approvals/'+id)
    expect(approval.classes).toContainEqual(expect.objectContaining({
      class:'money',facts:expect.objectContaining({measure:48,currency:'USD',provider:'sendgrid'}),
    }))
    expect((await site.decide(held)).body.approval.state).toBe('executed')
    await site.reopen()
    const approved = (await start(site,request)).result
    expect(approved.structuredContent).toMatchObject({activated:true,decision:'approval',operation_id:held.decision.id})
    expect(approved._meta['com.runeditrun/receipt'].approval_id).toBe(id)
    expect((await start(site,request)).result._meta['com.runeditrun/receipt']).toEqual(approved._meta['com.runeditrun/receipt'])
    expect(error(await foreign('pause',{revision_id:revised.revision_id,version:1,action:'retire',...fresh()},'pause')))
      .toBe('approval_evidence_changed')
    expect(await control(site,original.revision_id,1)).toMatchObject({applied:false})
    expect(await control(site,revised.revision_id,1,'retire')).toMatchObject({state:'retired'})
    expect(site.marketing()).toHaveLength(0)
  })
})

test('[FLOW-011] review, flag and undo keep queued work stopped with receipts intact',async () => {
  await newsletter([],async site=>{
    await enable(site)
    await site.policy([automatic,{id:'watch',class:'external',do:'review'}])
    const {revision_id} = await save(site)
    const args = {...(await preview(site,revision_id)).activation,...fresh()}
    const open = await start(site,args)
    const path = '/agents/api/reviews/'+open.result._meta['com.runeditrun/review'].id
    expect(open.result.structuredContent.delivery).toBe('awaiting_review')
    await site.signup('waiting@example.test')
    await site.tick()
    expect(await report(site,revision_id)).toMatchObject({review_state:'open',authority_current:false})
    site.queues.hold()
    await site.control(path+'/reviewed')
    await site.tick()
    expect((await report(site,revision_id)).steps[0]).toMatchObject({enrolled:1,queued:1})
    await site.control(path+'/flag')
    expect(await report(site,revision_id)).toMatchObject({review_state:'flagged',authority_current:false})
    await site.control(path+'/undo')
    site.queues.release()
    await site.reopen()
    await site.tick()
    expect(await report(site,revision_id)).toMatchObject({review_state:'undone',state:'retired',steps:[{retired:1},{retired:1}]})
    expect((await start(site,args)).result.structuredContent).toEqual(open.result.structuredContent)
    expect(site.marketing()).toHaveLength(0)
  })
})
