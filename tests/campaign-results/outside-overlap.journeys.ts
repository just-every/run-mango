import { test, expect } from '@playwright/test'
import { newsletter } from './agent-newsletter'
import { rule } from '../go-live/harness'
import { zip } from '../move-in/archive'

test('[AUD-005][MOVE-009] check silent outside copies against a frozen newsletter and withdraw evidence', async () => {
  const readers = ['silent', 'second', 'third', 'fourth'].map(name => name + '@example.test')
  await newsletter(readers, async site => {
    const { api, ownerForm } = site
    const { campaignId, revisionId } = await api('/api/campaigns', 'POST', {})
    const due = Date.now() + 86400000
    await api('/api/campaign-revisions/' + revisionId, 'PATCH', {
      name: 'Garden news', emailSubject: 'Market day', preheader: 'At the market',
      emailBody: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>',
      audienceRule: 'Garden readers', inclusionRuleJson: rule(readers), exclusionRulesJson: '[]',
      messageCategory: 'newsletter', trackingEnabled: true,
      subjectTest: { subjects: ['Market day', 'Garden market'], audiencePercent: 50, durationMinutes: 20,
        minimumClickPercent: 25, defaultVariant: 0 },
      steps: [{ channel: 'email', timezone: 'UTC', scheduledAt: new Date(due).toISOString(),
        sendByAt: new Date(due + 3600000).toISOString(), whyThisTime: 'Spring issue' }],
    })
    const base = '/api/campaigns/' + campaignId
    await api(base + '/approve', 'POST', { revisionId, idempotencyKey: crypto.randomUUID() })
    const eligibility = () => api(base + '/results?eligibilityRevisionId=' + revisionId)
    const before = await eligibility()
    expect(before).toMatchObject({ atApproval: 4, steps: [{ checked: 0 }] })

    const decision = Date.now()
    const ago = hours => new Date(decision - hours * 3600000).toISOString()
    const from = ago(24), to = ago(0), at = ago(6)
    const selector = { campaignId, revisionId, group: 'total', from, to, source: 'garden', outsideCampaignId: 'spring' }
    const clicker = 'clicker@example.test'
    const clicked = ['copy-1', 'email', clicker, at, 'accepted']
    const zoned = ago(11).replace('Z', '-05:00') // Same instant as at, six hours before the decision.
    const silent = ['copy-2', 'email', readers[0], zoned, 'accepted']
    const outside = ['copy-2', 'email', 'outside@example.test', zoned, 'accepted']
    async function importEvidence(rows?: string[][], start = from, actor = clicker) {
      const bytes = zip([
        { name: 'non-subscribed.csv', data: 'Email Address\n' + actor },
        { name: 'emails.csv', data: 'campaign_id,subject,total_sent\nspring,Market,2' },
        { name: 'reports/granular_activity/events.csv', data: 'campaign_id,email,action,timestamp,url\n' +
          'spring,' + actor + ',click,' + ago(5) + ',https://shop.example.test/market' },
        ...(rows ? [{ name: 'reports/newsletter-copies-v1.json', data: JSON.stringify(['garden', 'spring', start, to, 2, rows]) }] : []),
      ])
      async function upload(path, fingerprint?) {
        const form = new FormData()
        form.set('archive', new File([bytes], 'garden.zip', { type: 'application/zip' }))
        if (fingerprint) form.set('fingerprint', fingerprint)
        const response = await ownerForm('/api/audience/' + path, form)
        expect(response.status).toBe(200)
        return response.json()
      }
      const preview = await upload('archive-preview')
      let { archive } = await upload('archives', preview.fingerprint)
      const root = '/api/audience/archives/' + archive.id
      while (archive.state === 'applying') archive = (await api(root + '/continue', 'POST', {})).archive
      expect(archive).toMatchObject({ state: 'applied', summary: { engagement: { rows: 1, imported: 1 } } })
      const path = root + '/newsletter-overlap'
      const body = { ...selector, archiveSha256: archive.sha256 }
      const read = async (changes = {}) => {
        const response = await ownerForm(path, JSON.stringify({ ...body, ...changes }))
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toContain('no-store')
        const answer = await response.json()
        expect(JSON.stringify(answer)).not.toMatch(/@|copy-[12]|example\.test|recipient_step|contactId/)
        return answer
      }
      return { root, path, body, read }
    }

    const unavailable = { status: 'unavailable', matchedRecipients: null }
    const inside = await importEvidence([clicked, silent])
    const positive = await inside.read()
    expect(positive).toMatchObject({ ...inside.body, status: 'observed', coverage: 'as-declared', frozen: 4,
      acceptedCopies: 2, matchedRecipients: 1, matchedCopies: 1, unresolvedRecipients: 3 })
    expect(Date.parse(positive.observedAt)).toBeGreaterThanOrEqual(decision)
    const sample = await inside.read({ group: 'sample' })
    const rest = await inside.read({ group: 'remainder' })
    expect([sample.frozen, rest.frozen, sample.matchedRecipients + rest.matchedRecipients]).toEqual([2, 2, 1])
    expect(await inside.read({ from: at })).toMatchObject({ matchedRecipients: 1 })
    expect(await inside.read({ to: at })).toMatchObject({ status: 'unknown', acceptedCopies: 0 })
    expect(await inside.read({ source: 'another' })).toEqual(unavailable)
    expect(await inside.read({ outsideCampaignId: 'another' })).toEqual(unavailable)
    expect(await inside.read({ revisionId: campaignId })).toEqual(unavailable)
    expect(await inside.read({ archiveSha256: '0'.repeat(64) })).toEqual(unavailable)
    expect((await ownerForm(inside.path, JSON.stringify({ ...inside.body, email: readers[0] }))).status).toBe(400)
    expect((await site.request(site.origin + inside.path, { method: 'POST' })).status).toBe(401)
    expect(await eligibility()).toEqual(before)
    expect(site.marketing()).toHaveLength(0)

    await site.reopen()
    await site.optOut(readers[0])
    expect(await inside.read()).toMatchObject({ matchedRecipients: 1 })
    const undo = await ownerForm(inside.root + '/undo', '{}')
    const result = await undo.json()
    expect(undo.status, result.code ?? result.error).toBe(200)
    let { archive } = result
    expect(await inside.read()).toEqual(unavailable)
    while (archive.state === 'undoing') archive = (await api(inside.root + '/continue', 'POST', {})).archive
    expect(archive.state).toBe('undone')
    expect(await inside.read()).toEqual(unavailable)
    expect(await (await importEvidence()).read()).toEqual(unavailable)
    expect(await (await importEvidence([clicked])).read()).toMatchObject({ status: 'unknown', coverage: 'partial' })
    const second = (time: string, state: string) => ['copy-2', 'email', readers[0], time, state]
    expect(await (await importEvidence([clicked, second(at.slice(0, -1), 'accepted')])).read()).toEqual(unavailable)
    expect(await (await importEvidence([clicked, second(at, 'rejected')])).read()).toMatchObject({
      status: 'unknown', acceptedCopies: 1, matchedRecipients: 0 })
    expect(await (await importEvidence([clicked, second(at, 'unknown')])).read()).toMatchObject({
      status: 'unknown', coverage: 'partial', period: { unresolvedCopies: 1 } })
    expect(await (await importEvidence([clicked, silent, outside])).read()).toMatchObject({
      status: 'unknown', coverage: 'partial', period: { unresolvedCopies: 1 } })
    const partial = await importEvidence([clicked, silent, silent], ago(7))
    expect(await partial.read()).toMatchObject({ status: 'observed', coverage: 'partial', matchedCopies: 1 })
    const swapped = await importEvidence([clicked, outside])
    const negative = await swapped.read()
    expect(negative).toMatchObject({ status: 'unknown', frozen: 4, acceptedCopies: 2, matchedRecipients: 0, unresolvedRecipients: 4 })
    expect(positive.entrySha256).not.toBe(negative.entrySha256)
    console.log('Synthetic UTC window', from, to, 'outside copies', at, 'observed', positive.observedAt, negative.observedAt)
    expect(await eligibility()).toEqual(before)
    const { contacts } = await api('/api/contacts/search?address=' + encodeURIComponent(clicker))
    let { receipt } = await api('/api/contacts/' + contacts[0].id, 'DELETE')
    while (receipt.state === 'pending') receipt = (await api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
    expect(receipt.state).toBe('complete')
    expect(await swapped.read()).toEqual(unavailable)
    expect(await partial.read()).toEqual(unavailable)
    const other = 'later@example.test'
    const fresh = await importEvidence([['copy-1', 'email', other, at, 'accepted'], silent], from, other)
    expect(await fresh.read()).toMatchObject({ matchedRecipients: 1 })
    await site.stop()
    expect(await fresh.read()).toEqual(unavailable)
    expect((await ownerForm('/api/auth/signout', '{}')).status).toBe(204)
    expect((await ownerForm(inside.path, JSON.stringify(inside.body))).status).toBe(401)
  })
})
