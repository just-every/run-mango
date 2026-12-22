import { test, expect } from '@playwright/test'
import { error, fresh } from './agent-newsletter'
import { campaign, formDesk, list, names, publication, reference, scopes } from './form-journey'

test('[FORM-001][FORM-004][FORM-005] from zero to affirmative signup, withdrawal, suppression, erasure and retirement', async () => {
  await campaign(async site => {
    const desk = await formDesk(site)
    const { call, tool, page, info, capture, submit, review, measure, create } = desk
    await site.api('/api/settings/opt-in/hosted','PUT',{mode:'single'})
    const handoffs = async () => (await site.api('/api/insights')).costs.byCampaign
      .filter(row => row.operation === 'confirmation-handoff').reduce((n,row) => n + row.facts,0)
    const before = site.edge.sends.length
    const visible = async () => (await site.tools('forms:read campaigns:write')).map(item => item.name)
    expect(await visible()).toEqual(['mango.forms.report','mango.issues.discard','mango.issues.draft','mango.switchon.load','mango.switchon.record'])
    for (const name of Object.keys(names)) {
      expect((await site.tools(scopes[name])).map(item => item.name)).toEqual([names[name]])
      expect(await site.status(names[name],create,'forms:read campaigns:send campaigns:write')).toBe(403)
    }
    expect(error(await call('draft',{...create,list:'another',...fresh()}))).toBe('invalid_arguments')
    expect(error(await call('draft',{...create,image_base64:'broken',...fresh()}))).toBe('invalid_arguments')
    const saved = await tool('draft',create)
    await site.reopen()
    expect(await tool('draft',create)).toEqual(saved)
    expect(error(await call('draft',{...create,title:'Changed request'}))).toBe('idempotency_conflict')
    const first = await review()
    expect(first).toMatchObject({...reference(saved), state:'draft', public_url:null, blockers:[], opt_in:'double'})
    expect((await page()).status).toBe(404)
    expect((await site.request(site.origin + '/media/' + first.image_sha256)).status).toBe(404)
    expect(await measure(first)).toMatchObject({captures:0, pending:0, confirmed_signups:0})
    expect(error(await call('measure',{form_id:saved.form_id,list:'missing'}))).toBe('invalid_arguments')
    const edit = await desk.revise(saved)
    expect(edit.version).toBe(2)
    expect(error(await call('draft',{...create,...reference(saved),...fresh()}))).toBe('approval_evidence_changed')
    expect(error(await call('publish',publication(first)))).toBe('approval_evidence_changed')
    const proposal = await review()
    const publish = publication(proposal)
    expect(await site.status(names.publish,publish,'forms:write forms:inspect')).toBe(403)
    expect(error(await site.otherAgent(names.publish,publish,scopes.publish))).toBe('approval_evidence_changed')
    expect(error(await call('publish',{...publish,list:'another',...fresh()}))).toBe('invalid_arguments')
    expect(error(await site.otherAgent(names.measure,{form_id:saved.form_id,list},scopes.measure))).toBe('approval_evidence_changed')
    const receipt = await call('publish',publish)
    expect(receipt.decision).toMatchObject({disposition:'autonomous',classes:expect.arrayContaining([
      expect.objectContaining({class:'external',facts:{counterparty:'public',measure:1}}),
      expect.objectContaining({class:'live',facts:{service:'signup:' + saved.form_id,measure:1}}),
    ])})
    expect(receipt.result.structuredContent.public_url).toBe(desk.pageUrl)
    await site.reopen()
    expect(await tool('publish',publish)).toEqual(receipt.result.structuredContent)
    const audit = await site.person('/agents/api/audit?class=external')
    expect(audit.differs_from_policy).toBe(0)
    expect(audit.rows.filter(row => row.outcome === 'done')).toMatchObject([
      {tool:names.publish,resource:{kind:'signup-form-revision',id:edit.revision_id},approval:null},
    ])
    expect((await site.api('/api/audience/landing-pages')).pages).toEqual([
      expect.objectContaining({url:desk.pageUrl,published:true,title:proposal.title}),
    ])
    expect(await review()).toMatchObject({public_url:desk.pageUrl,state:'published',published_revision_id:edit.revision_id})
    const document = await page()
    expect(document.status).toBe(200)
    expect(document.headers.has('Set-Cookie')).toBe(false)
    const html = await document.text()
    for (const copy of [proposal.title,proposal.description,proposal.privacy_url,proposal.action,proposal.consent_text]) {
      expect(html.includes(copy)).toBe(true)
    }
    const original = await info()
    expect(original.page.url).toBe(desk.pageUrl)
    expect((await site.request(original.page.imageUrl)).status).toBe(200)
    await desk.revise(edit,'Orchard open days')
    expect((await info()).page.title).toBe(proposal.title)
    const revision = await review()
    expect(revision.pending_changes).toBe(true)
    const replacement = await tool('publish',publication(revision))
    expect(replacement.public_url).toBe(desk.pageUrl)
    expect(error(await call('remove',{...reference(edit),...fresh()}))).toBe('approval_evidence_changed')
    const reader = 'reader@example.test'
    expect(await submit(reader,original.info.disclosure)).toBe(409)
    const current = await info()
    expect(current.page.title).toBe(revision.title)
    expect(current.info.challengeEnabled).toBe(true)
    const {disclosure} = current.info
    expect(await submit(reader,disclosure,{list:'other'})).toBe(400)
    expect(await submit(reader,disclosure,{consent:false})).toBe(400)
    expect(await submit(reader,disclosure,{'cf-turnstile-response':''})).toBe(400)
    expect(site.edge.sends.length).toBe(before)

    const confirm = await capture(reader)
    expect(await confirm('GET')).toBe(200)
    expect(await submit(reader,disclosure)).toBe(202)
    expect(await measure(saved)).toMatchObject({captures:1,pending:1,confirmed_signups:0})
    expect(await confirm()).toBe(200)
    expect(await confirm()).toBe(410)
    expect(await submit(reader,disclosure)).toBe(202)
    expect(site.edge.sends.length).toBe(before+1)
    expect(await measure(saved)).toMatchObject({captures:1,pending:0,confirmations:1,confirmed_signups:1,opted_out:0})
    expect(await handoffs()).toBe(1)
    const other = await formDesk(site,'summer-days')
    const { image_base64, ...shared } = other.create
    expect(error(await other.call('draft',{...shared,image_sha256:'0'.repeat(64),...fresh()}))).toBe('invalid_arguments')
    const second = await other.tool('draft',{...shared,image_sha256:first.image_sha256})
    await other.tool('publish',publication(await other.review()))
    expect(error(await call('publish',{...publication(revision),form_id:second.form_id}))).toBe('approval_evidence_changed')
    expect(await other.submit(reader,disclosure)).toBe(409)
    expect(await other.measure(second)).toMatchObject({captures:0,confirmed_signups:0})
    await site.optOut(reader)
    expect(await confirm()).toBe(410)
    expect(await measure(saved)).toMatchObject({confirmed_signups:1,opted_out:1})
    const again = await capture(reader)
    expect((await measure(saved)).confirmed_signups).toBe(1)
    expect(await again()).toBe(200)
    expect(await measure(saved)).toMatchObject({confirmed_signups:1,confirmations:2,opted_out:0})
    await site.optOut(reader)
    const later = 'withdrawn@example.test'
    const withdraw = await capture(later)
    await site.optOut(later)
    expect(await withdraw()).not.toBe(200)
    expect((await measure(saved)).confirmed_signups).toBe(1)
    const { token } = await site.api('/api/settings/integrations','POST',{name:'Synthetic restriction',scopes:['contacts:write']})
    const suppressed = await site.request(site.origin + '/api/integrations/v1/suppressions',{
      method:'POST', headers:{Authorization:'Bearer ' + token,'Content-Type':'application/json'},
      body:JSON.stringify({email:reader,reason:'Owner restriction',idempotencyKey:crypto.randomUUID()}),
    })
    expect(suppressed.status).toBe(200)
    await suppressed.body.cancel()
    const count = site.edge.sends.length
    expect(await submit(reader,disclosure)).toBe(202)
    expect((await measure(saved)).suppressed).toBe(1)
    const { contacts } = await site.api('/api/contacts/search?address=' + encodeURIComponent(reader))
    let { receipt: erasure } = await site.api('/api/contacts/' + contacts[0].id,'DELETE')
    while (erasure.state === 'pending') erasure = (await site.api('/api/audience/erasures/' + erasure.reference + '/resume','POST')).receipt
    expect(erasure.state).toBe('complete')
    expect(await measure(saved)).toMatchObject({captures:1,confirmed_signups:0})
    expect(await submit(reader,disclosure)).toBe(202)
    expect(site.edge.sends.length).toBe(count)
    expect(await confirm()).not.toBe(200)
    const remove = {...reference(revision),...fresh()}
    expect(await site.status(names.remove,remove,scopes.publish)).toBe(403)
    expect(error(await site.otherAgent(names.remove,remove,scopes.remove))).toBe('approval_evidence_changed')
    expect(error(await call('remove',{...remove,form_id:second.form_id,...fresh()}))).toBe('approval_evidence_changed')
    const closed = await tool('remove',remove)
    await site.reopen()
    expect(await tool('remove',remove)).toEqual(closed)
    expect(await review()).toMatchObject({state:'retired',public_url:null})
    expect((await page()).status).toBe(404)
    expect(await submit(later,disclosure)).toBe(404)
    expect(await tool('publish',publish)).toEqual(receipt.result.structuredContent)
    const refused = await call('publish',publication(revision))
    expect(error(refused)).toBe('approval_evidence_changed')
    expect(JSON.stringify(refused)).toContain('This page was retired')
    expect((await page()).status).toBe(404)
    expect((await other.page()).status).toBe(200)
    expect((await other.info()).page.imageUrl).toBe(original.page.imageUrl)
    expect((await site.request(original.page.imageUrl)).status).toBe(200)
    expect(await handoffs()).toBe(3)
    expect((await other.page()).status).toBe(200)
    // One mail is refused for good and one answer is lost. The visitor reads the same as anyone; the agent reads both apart.
    const open = await other.info()
    expect(open.info.replyAddress).toBe('reply@example.test')
    const mail = async () => {
      const { forms, confirmation_mail } = await site.tool('mango.forms.report',{},'forms:read')
      expect(forms.map(form => form.refusals)).toEqual([0,0])
      expect(JSON.stringify(confirmation_mail)).not.toContain('@')
      return confirmation_mail
    }
    expect(await mail()).toEqual({failed:0,outcome_unknown:0,waiting:0,next:[]})
    site.edge.behavior.refuse('refused@example.test',400,1)
    site.edge.loseResponseFor('lost@example.test')
    for (const email of ['refused@example.test','lost@example.test','lost@example.test']) {
      await site.waitForHandoff()
      expect(await other.submit(email,open.info.disclosure)).toBe(202)
    }
    const lost = site.edge.sends.filter(send => send.to === 'lost@example.test')
    expect(lost).toHaveLength(1)
    expect(await mail()).toMatchObject({failed:1,outcome_unknown:1,waiting:0,next:[expect.stringContaining('failed:'),expect.stringContaining('outcome_unknown:')]})
    await site.notify(lost[0],['delivered'])
    expect(await mail()).toMatchObject({failed:1,outcome_unknown:0,next:[expect.stringContaining('failed:')]})
    expect((await site.api('/api/settings/opt-in')).points).toContainEqual(expect.objectContaining({point:'hosted',mode:'single'}))
    expect(site.marketing().length).toBe(0)
  })
})
