import { test, expect } from '@playwright/test'
import { setTimeout as wait } from 'node:timers/promises'
import { providerEdge } from '../go-live/edge'
import { event, eventSigner } from '../go-live/sendgrid-events'
import { consent, sender } from '../go-live/harness'
import { agentInstallation } from './agent-installation.mjs'

test('[REPORT-002][RESULT-001] follow a saved signup cohort through approval, delivery, opt-out and erasure', async () => {
  const edge = await providerEdge(), signer = eventSigner()
  let site
  try {
    site = await agentInstallation(edge, signer)
    const { api, tool, request, origin, scheduled } = site
    const report = (args = {}) => tool('mango.newsletter.report', args, 'reports:read')
    const preview = async audience_id => (await tool('mango.audiences.list', { audience_id }, 'campaigns:read')).preview
    async function confirm(pattern: RegExp) {
      const text = edge.sends.at(-1)!.body.content.find(part => part.type === 'text/plain').value
      const response = await request(text.match(pattern)[0], { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })
      expect(response.status).toBe(200)
      await response.body.cancel()
    }
    await api('/api/settings/sender', 'PUT', sender)
    await api('/api/settings/link-hosts', 'PUT', { hosts: 'shop.example.test' })
    await api('/api/settings/sender/confirmation', 'POST', {})
    await confirm(/https:\/\/\S+\/sender-check\/\S+/)

    const from = new Date().toISOString()
    async function signup(email: string) {
      await wait(650) // Provider pacing applies to confirmation mail too.
      const { disclosure } = await api('/subscribe/info')
      const { receipt } = await api('/subscribe/info', 'POST', { embedded: false, medium: 'social' })
      await api('/subscribe', 'POST', { email, consent: true, disclosure, formReceipt: receipt })
      await confirm(/https:\/\/\S+\/consent\/confirm\/\S+/)
    }
    await signup('one@example.test')
    await signup('two@example.test')
    await wait(650)
    await api('/api/contacts/consent', 'POST', { ...consent, messageCategory: 'product-updates',
      contact: { email: 'other@example.test', displayName: 'Other' }, occurredAt: new Date().toISOString() })
    await confirm(/https:\/\/\S+\/consent\/confirm\/\S+/)
    const { rows, window } = (await report({ from })).signup_cohorts
    const social = rows.find(row => row.source === 'Social')
    const other = rows.find(row => row.list === 'product-updates')
    expect(social.confirmed).toBe(2)
    expect(other.confirmed).toBe(1)
    await signup('outside@example.test')
    expect((await preview(social.audience_id)).eligible_count).toBe(2)
    const empty = await report({ from: window.to, to: new Date().toISOString(), list: 'product-updates' })
    expect(empty.signup_cohorts.rows).toEqual([])

    async function approve(row, tracking_enabled: boolean) {
      const saved = await tool('mango.issues.draft', { subject: 'Winter ' + row.list, preheader: 'News from the market',
        body_html: '<p>Read our <a href="https://shop.example.test/market">market guide</a>.</p>',
        tracking_enabled, audience_id: row.audience_id, idempotency_key: crypto.randomUUID() }, 'campaigns:write')
      const { campaign_id, revision_id } = saved
      const results = async () => (await report({ campaign_id })).issues[0].results
      expect(await results()).toBeUndefined()
      const due = Date.now() + 5000
      await api('/api/campaign-revisions/' + revision_id, 'PATCH', { steps: [{ channel: 'email', timezone: 'UTC',
        scheduledAt: new Date(due).toISOString(), sendByAt: new Date(due + 3600000).toISOString(), whyThisTime: 'Winter issue' }] })
      const review = await tool('mango.issues.review', { campaign_id }, 'campaigns:read')
      expect(review.audience.eligible_count).toBe(row.confirmed)
      expect(review.ready_to_approve).toBe(true)
      await api('/api/campaigns/' + campaign_id + '/approve', 'POST', {
        revisionId: revision_id, savedAt: review.saved_at, idempotencyKey: crypto.randomUUID(),
      })
      expect(await results()).toMatchObject({ revision_id, accepted_recipients: 0, click_rate: null, click_coverage: 'no_acceptance' })
      await wait(due - Date.now() + 300)
      await scheduled({ cron: '* * * * *' })
      await expect.poll(async () => (await results()).accepted, { timeout: 30000 }).toBe(row.confirmed)
      return { campaign_id, revision_id, results }
    }
    const primary = await approve(social, true)
    expect(await site.status('mango.newsletter.report', { campaign_id: primary.campaign_id }, 'campaigns:read')).toBe(403)
    const audience = { revision_id: primary.revision_id, audience_id: social.audience_id, accepted_recipients: 2,
      signup_cohort: { ...window, source: 'Social', list: 'newsletter', confirmed_by: 'confirmation_link' } }
    expect(await primary.results()).toMatchObject({ ...audience, accepted: 2, unresolved: 2, delivered: 0, click_rate: null })
    const control = await approve(other, false)
    expect(await control.results()).toMatchObject({ accepted: 1, click_coverage: 'tracking_off', click_rate: null,
      signup_cohort: { ...window, list: 'product-updates' } })

    const sends = edge.sends.filter(send => send.body.headers?.['List-Unsubscribe'])
    expect(sends).toHaveLength(3)
    const [reader, bounce, separate] = sends
    const html = reader.body.content.find(part => part.type === 'text/html').value
    const link = html.match(/href="(https:\/\/[^" ]+\/l\/[^" ]+)"/)[1]
    for (const agent of ['Proofpoint URL scanner', 'Mozilla/5.0', 'Mozilla/5.0']) {
      const response = await request(link, { headers: { 'User-Agent': agent } })
      expect(response.status).toBe(302)
      await response.body?.cancel()
    }
    expect(await primary.results()).toMatchObject({ ...audience, delivered: 0, unique_clickers: 1, unsubscribes: 0 })
    const leave = reader.body.headers['List-Unsubscribe'].slice(1, -1)
    for (let i = 0; i < 2; i++) {
      const response = await request(leave, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'List-Unsubscribe=One-Click' })
      expect(response.status).toBe(200)
      await response.body.cancel()
    }
    // Delivery arrives after engagement, with the event time from the earlier handoff.
    const fact = (kind, send, extra = {}) => event(kind, send.to, send.at + 1000, send.messageId, send.body.personalizations[0].custom_args, extra)
    await wait(1050)
    const batch = Buffer.from(JSON.stringify([fact('delivered', reader), fact('delivered', separate),
      fact('bounce', bounce, { type: 'bounce', status: '5.1.1', reason: 'Unknown user' })]))
    for (let i = 0; i < 2; i++) {
      const response = await request(origin + '/webhooks/mail/sendgrid', { method: 'POST', body: batch, headers: signer.headers(batch) })
      expect(response.status).toBe(204)
    }
    const outcomes = { ...audience, accepted: 2, delivered: 1, bounced: 1, unresolved: 0, unsubscribes: 1 }
    expect(await primary.results()).toMatchObject({ ...outcomes, human_clicks: 2, unique_clickers: 1, automated_requests: 1,
      links: [{ positions: [1], unique_clickers: 1 }], click_rate: 0.5, click_coverage: 'tracked' })
    expect(await control.results()).toMatchObject({ delivered: 1, bounced: 0, unsubscribes: 0, human_clicks: 0, click_rate: null })
    expect((await preview(social.audience_id)).eligible_count).toBe(0)
    const missing = await report({ campaign_id: primary.campaign_id, list: 'missing' })
    expect(missing.signup_cohorts.status).toBe('no_source')
    expect(missing.issues[0].results).toMatchObject(outcomes)
    const retained = { revision_id: primary.revision_id, recipients: 2, attempted: 2, accepted: 2, delivered: 1,
      bounced: 1, unsubscribes: 1, last_delivered_at: expect.any(String), last_bounced_at: expect.any(String) }
    expect(missing.revision_history.rows).toMatchObject([{ ...retained, clicked: 1, click_coverage: 'retained_only' }])
    expect((await report({ from: window.to, list: 'newsletter' })).signup_cohorts.rows).toMatchObject([
      { confirmed: 1, source: 'Social', engaged: 0, opted_out: 0 },
    ])
    const { contacts } = await api('/api/contacts/search?address=' + encodeURIComponent(reader.to))
    expect(JSON.stringify(missing)).not.toContain(contacts[0].id)
    let { receipt } = await api('/api/contacts/' + contacts[0].id, 'DELETE')
    while (receipt.state === 'pending') receipt = (await api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    expect(await primary.results()).toMatchObject({ ...outcomes, unique_clickers: 0, human_clicks: 0,
      // Only the bounced reader is left, so there is nothing to rate.
      click_coverage: 'erased', erased_recipients: 1, click_rate: null })
    const history = await report({ campaign_id: primary.campaign_id, history_only: true })
    expect(history.revision_history.rows).toMatchObject([{ ...retained, clicked: 0, click_coverage: 'erased' }])
    expect(JSON.stringify(history)).not.toContain(contacts[0].id)
    const final = await report(window)
    expect(final.signup_cohorts.rows.find(row => row.source === 'Social')).toMatchObject({ confirmed: 1, engaged: 0 })
    expect(final.issues.find(row => row.campaign_id === primary.campaign_id).results.click_rate).toBeNull()
    expect(edge.unexpected).toHaveLength(0)
  } finally {
    try { await site?.close() } finally { await edge.close() }
  }
})
