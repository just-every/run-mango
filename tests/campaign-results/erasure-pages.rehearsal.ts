import { test, expect } from '@playwright/test'
import { commit, sendTime } from './agent-newsletter'
import { withWorkerBuilds } from './worker-builds'

for (const legacy of [true, false]) test('[CONT-013][RESULT-001] resume across recipient pages started on ' + (legacy ? '.29' : '.30'), async () => {
  await withWorkerBuilds(process.env.MANGO_PREVIOUS_DIST!, async (site, upgrade, rollback) => {
    const { api, queues } = site
    if (!legacy) await upgrade()
    queues.hold()
    const issue = await site.draft({ send_at: sendTime(Date.now() + 86400000) })
    const { campaign_id } = issue
    const args = commit(issue)
    const scheduled = (await site.send(args)).result.structuredContent
    expect(scheduled).toMatchObject({ scheduled: true, recipients: 4 })
    expect((await site.send(args)).result.structuredContent).toEqual(scheduled)
    const base = '/api/campaigns/' + campaign_id
    const replace = async (length: number) => {
      const { revisionId } = await api(base + '/edit-schedule', 'POST', {})
      const steps = Array.from({ length }, (_, i) => {
        const at = Date.now() + (i + 1) * 86400000
        return { channel: 'email', timezone: 'UTC', scheduledAt: new Date(at).toISOString(),
          sendByAt: new Date(at + 3600000).toISOString(), whyThisTime: 'Market hours' }
      })
      await api('/api/campaign-revisions/' + revisionId, 'PATCH', { steps })
      await api(base + '/approve', 'POST', { revisionId, idempotencyKey: crypto.randomUUID() })
      return revisionId
    }
    await replace(24)
    const revisionId = await replace(18)
    const db = await site.database('DB')
    // Retained acceptance fixture. Keep original approval, steps and frozen keys.
    const { results } = await db.prepare(`UPDATE recipient_steps SET provider='sendgrid', attempt_count=1,
      transport_disposition='accepted', provider_accepted_at=? WHERE revision_id=? RETURNING id`)
      .bind(Date.now(), revisionId).all()
    expect(results.length).toBe(72)
    // The third reader's block straddles the first erasure page.
    const { results: readers } = await db.prepare(`SELECT contact_id FROM recipient_steps
      WHERE revision_id=? GROUP BY contact_id ORDER BY min(rowid)`).bind(revisionId).all()
    const [, , { contact_id: survivorContactId }, { contact_id: mergedContactId }] = readers
    const check = async readers => {
      const detail = (await site.report(campaign_id)).results
      const list = await site.tool('mango.newsletter.report', {}, 'reports:read')
      console.log('accepted steps, detail and summary readers', detail.accepted, detail.accepted_recipients, list.issues[0].results.accepted_recipients)
      expect(detail.click_coverage).not.toBe('no_acceptance')
      expect(detail).toMatchObject({ accepted: 72, accepted_recipients: readers })
      expect(list.issues[0].results.accepted_recipients).toBe(readers)
    }
    await check(4)
    if (!legacy) {
      await api('/api/contacts/merge', 'POST', { survivorContactId, mergedContactId })
    }
    const { receipt } = await api('/api/contacts/' + survivorContactId, 'DELETE')
    const job = '/api/audience/erasures/' + receipt.reference
    const resume = async () => (await api(job + '/resume', 'POST')).receipt
    const progress = async () => (await site.database('DB')).prepare(`SELECT cursor, revision,
      json_extract(scope_json,'$.recipientSalt') salt FROM audience_erasures`).first()
    let current = receipt
    for (let i = 0; i < 400 && !current.removed.recipient_steps; i++) current = await resume()
    const before = await progress()
    expect(current.removed.recipient_steps).toBeGreaterThan(0)
    expect(current.removed.recipient_steps).toBeLessThan(legacy ? 43 : 86)
    expect(Boolean(before.salt)).toBe(!legacy)
    await upgrade()
    expect((await api(job)).receipt).toEqual(current)
    const pair = await Promise.all([resume(), resume()])
    const after = await progress()
    console.log('page', before.cursor, 'concurrent progress', after.cursor, after.revision - before.revision, pair.map(r => r.removed.recipient_steps))
    expect(after.revision).toBeGreaterThan(before.revision)
    if (after.cursor) expect(!!after.salt && (legacy || after.salt === before.salt)).toBe(true)
    if (after.cursor) await resume()
    expect((await progress()).salt).toBeNull()
    for (let i = 0; i < 400 && current.state === 'pending'; i++) current = await resume()
    expect(current).toMatchObject({ state: 'complete', reference: receipt.reference, removed: { recipient_steps: legacy ? 43 : 86 } })
    const verify = async () => {
      expect(await resume()).toEqual(current)
      const native = await api(base + '/recipients?revisionId=' + revisionId + '&limit=1000')
      expect(native.rows.filter(row => !row.identityAvailable)).toHaveLength(legacy ? 18 : 36)
      expect(new Set(native.rows.map(row => row.recipientStepId)).size).toBe(72)
      expect(site.marketing()).toHaveLength(0)
    }
    await verify()
    await check(legacy ? null : 4)
    await rollback()
    await verify()
    await upgrade()
    await verify()
    await check(legacy ? null : 4)
  })
})
