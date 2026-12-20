import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { providerEdge } from '../go-live/edge'
import { eventSigner } from '../go-live/sendgrid-events'
import { consent, sender } from '../go-live/harness'
import { agentInstallation } from './agent-installation.mjs'

test('[AUD-005][AUD-007] the owner can reopen the approved email comparison after list and permission changes', async () => {
  const edge = await providerEdge()
  let site
  try {
    site = await agentInstallation(edge, eventSigner(), { ownerOnly: true })
    const { api, request, origin } = site
    async function confirm(pattern: RegExp) {
      const text = edge.sends.at(-1)!.body.content.find(part => part.type === 'text/plain').value
      const response = await request(text.match(pattern)[0], { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })
      expect(response.status).toBe(200)
      await response.body.cancel()
    }
    await api('/api/settings/sender', 'PUT', sender)
    await api('/api/settings/sender/confirmation', 'POST', {})
    await confirm(/https:\/\/\S+\/sender-check\/\S+/)
    await api('/api/settings/properties', 'POST', {key:'garden', label:'Garden', type:'text', options:[]})
    const member = (id: string, yes: boolean) => api('/api/contacts/' + id + '/properties', 'PUT', {fields:{garden:yes ? 'yes' : 'no'}})
    const leave = (id: string) => api('/api/contacts/' + id + '/opt-out', 'POST', {channel:'email'})
    const ids = []
    for (const name of ['outside', 'removed', 'optout', 'control', 'refused']) {
      await wait(650)
      const email = name + '@example.test'
      await api('/api/contacts/consent', 'POST', {...consent, contact:{email, displayName:`Reader ${name}`}, occurredAt:new Date().toISOString()})
      await confirm(/https:\/\/\S+\/consent\/confirm\/\S+/)
      const {contacts} = await api('/api/contacts/search?address=' + encodeURIComponent(email))
      ids.push(contacts[0].id)
      await member(contacts[0].id, name !== 'outside')
    }
    const {campaignId, revisionId} = await api('/api/campaigns', 'POST', {})
    const base = '/api/campaigns/' + campaignId
    const path = base + '/results?eligibilityRevisionId=' + revisionId
    edge.behavior.refuse('refused@example.test', 400, 1)
    const due = Date.now() + 6000
    await api('/api/campaign-revisions/' + revisionId, 'PATCH', {
      name:'Garden news', emailSubject:'Garden news', preheader:'The first spring market',
      emailBody:'<p>Come to the spring market.</p>', audienceRule:'Garden readers', messageCategory:'newsletter',
      inclusionRuleJson:JSON.stringify({version:1, operator:'all', predicates:[
        {sourceType:'contact', field:'property', property:'garden', comparator:'eq', value:'yes'}]}),
      exclusionRulesJson:'[]', steps:[{channel:'email', timezone:'UTC', scheduledAt:new Date(due).toISOString(),
        sendByAt:new Date(due + 3600000).toISOString(), whyThisTime:'Spring issue'}],
    })
    const approval = {revisionId, idempotencyKey:crypto.randomUUID()}
    expect((await site.read(path)).status).toBe(404)
    await api(base + '/approve', 'POST', approval)
    expect((await site.read(path.replace(campaignId, 'different'))).status).toBe(404)
    expect((await request(origin + path)).status).toBe(401)
    expect(await api(path)).toMatchObject({atApproval:4, steps:[{complete:false, atDispatch:null, unknown:4}]})
    await member(ids[0], true)
    await member(ids[1], false)
    await leave(ids[2])
    await api(base + '/approve', 'POST', approval)
    await wait(due - Date.now() + 300)
    await site.scheduled({cron:'* * * * *'})
    await expect.poll(async () => (await api(base)).campaign.state, {timeout:30000}).toBe('completed')
    const result = await api(path)
    expect(result).toMatchObject({campaignId, revisionId, atApproval:4, steps:[{complete:true, atDispatch:2,
      observed:{eligible:2, membership:1, permission:1, other:0}, unknown:0, recordedAcceptances:1}]})
    expect(JSON.stringify(result)).not.toMatch(/@|garden|optout/i)
    for (const id of ids) expect(JSON.stringify(result)).not.toContain(id)
    expect(edge.behavior.attempts.filter(a => a.status === 400)).toHaveLength(1)
    await member(ids[1], true)
    await member(ids[3], false)
    await leave(ids[3])
    await site.reopen()
    expect(await api(path)).toEqual(result)
    expect(edge.sends.filter(send => send.body.headers?.['List-Unsubscribe']).map(send => send.to)).toEqual(['control@example.test'])
    let {receipt} = await api('/api/contacts/' + ids[3], 'DELETE')
    while (receipt.state === 'pending') receipt = (await api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    expect(await api(path)).toEqual(result)

    // Simulate a mixed rollout, then a pre-migration dispatch. Neither a
    // provider receipt nor a skip label can fill the missing decisions.
    const db = await site.database('DB')
    await db.prepare("UPDATE recipient_steps SET dispatch_eligibility=NULL WHERE dispatch_eligibility='permission'").run()
    expect((await api(path)).steps[0]).toMatchObject({complete:false, checked:3, unknown:1, atDispatch:null})
    await db.prepare('UPDATE recipient_steps SET dispatch_eligibility=NULL').run()
    expect((await api(path)).steps[0]).toMatchObject({checked:0, unknown:4, atDispatch:null, observed:null, recordedAcceptances:1})
    await db.prepare('UPDATE campaign_audiences SET as_of_at=as_of_at-1').run()
    expect(await api(path)).toMatchObject({atApproval:null, steps:[{unknown:null, atDispatch:null}]})
    expect(edge.unexpected).toEqual([])
  } finally {
    try { await site?.close() } finally { await edge.close() }
  }
})
