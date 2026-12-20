import { test, expect } from '@playwright/test'
import { commit, sendTime } from './agent-newsletter'
import { withWorkerBuilds } from './worker-builds'

test('[CONT-013][RESULT-001] finish a .29 merged deletion and return with the same anonymous outcomes', async () => {
  const parent = process.env.MANGO_PREVIOUS_DIST
  if (!parent) throw new Error('Set MANGO_PREVIOUS_DIST to the unmodified v0.5.29 dist')
  await withWorkerBuilds(parent, async (site, upgrade, rollback) => {
    const { api, queues } = site
    const signed = campaign_id => site.tool('mango.newsletter.report', { campaign_id }, 'reports:read')
    const path = ({ campaign_id, revision_id }) => '/api/campaigns/' + campaign_id + '/recipients?revisionId=' + revision_id
    // Separate revision and step controls, cancelled before any handoff.
    const future = await site.draft({ send_at: sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00' })
    expect((await site.send(commit(future))).result.structuredContent.scheduled).toBe(true)
    const base = '/api/campaigns/' + future.campaign_id
    const { revisionId } = await api(base + '/edit-schedule', 'POST', {})
    await api('/api/campaign-revisions/' + revisionId, 'PATCH', {
      steps: [1, 2].map(day => {
        const at = Date.now() + day * 86400000
        return { channel: 'email', timezone: 'UTC', scheduledAt: new Date(at).toISOString(),
          sendByAt: new Date(at + 3600000).toISOString(), whyThisTime: 'Market hours' }
      }),
    })
    await api(base + '/approve', 'POST', { revisionId, idempotencyKey: crypto.randomUUID() })
    await api(base + '/cancel', 'POST', {})

    const issue = await site.draft()
    const { campaign_id, revision_id } = issue
    const args = commit(issue)
    queues.hold()
    const scheduled = (await site.send(args)).result.structuredContent
    expect(scheduled).toMatchObject({ scheduled: true, recipients: 4 })
    expect((await site.send(args)).result.structuredContent).toEqual(scheduled)
    queues.release()
    await site.tick()
    await expect.poll(async () => (await site.report(campaign_id)).results.accepted, { timeout: 30000 }).toBe(4)
    queues.hold()
    const [a, b, c, d] = site.marketing()
    await site.notify(a, ['delivered'])
    await site.notify(b, ['bounce'])
    const attempts = site.edge.behavior.attempts.length
    const rows = async sql => (await (await site.database('DB')).prepare(sql).all()).results
    const commitments = async () => JSON.stringify([
      await rows('SELECT * FROM agent_door_calls ORDER BY agent,key'),
      await rows("SELECT * FROM agent_door_usage WHERE classes LIKE '%external%' ORDER BY decision_id"),
      await rows('SELECT id,revision_id,step_id,attempt_count FROM recipient_steps ORDER BY id'),
    ])
    const original = await commitments()
    const before = await api(path(issue))
    expect(before.total).toBe(4)
    const pair = before.rows.filter(row => [a.to, b.to].includes(row.destination))
    expect(pair.map(row => row.disposition).sort()).toEqual(['bounced', 'delivered'])
    const [survivorContactId, mergedContactId] = pair.map(row => row.contactId)
    await site.optOut(a.to)
    await api('/api/contacts/merge', 'POST', { survivorContactId, mergedContactId })
    const { receipt } = await api('/api/contacts/' + survivorContactId, 'DELETE')
    const job = '/api/audience/erasures/' + receipt.reference
    const resume = async () => (await api(job + '/resume', 'POST')).receipt
    const blocked = async () => {
      expect((await api(job)).receipt.state).toBe('pending')
      const response = await site.read(path(issue))
      expect(response.status).toBe(503)
      expect(await response.json()).toEqual({ error: 'contact_erasure_in_progress' })
      const denied = await site.call('mango.newsletter.report', { campaign_id }, 'reports:read')
      expect(denied.status).toBe(500)
      expect(denied.result).toBeUndefined()
    }
    const finish = async () => {
      for (let i = 0; i < 400; i++) {
        const current = await resume()
        if (current.state === 'complete') return current
      }
      throw new Error('Erasure still pending')
    }
    await expect(finish()).rejects.toThrow('POST api HTTP 500')
    await blocked()
    const pending = (await api(job)).receipt
    await upgrade()
    expect((await api(job)).receipt).toEqual(pending)
    await blocked()
    expect((await resume()).removed.recipient_steps).toBe(8)
    await blocked() // Recipient rows changed, but the rest of the cascade is private.
    const done = await finish()
    expect(done).toMatchObject({ reference: receipt.reference, state: 'complete', retainedChannels: ['email'], removed: { recipient_steps: 8 } })
    const verify = async (delivered: number) => {
      expect(await resume()).toEqual(done)
      const native = await api(path(issue))
      expect(native.total).toBe(4)
      const count = disposition => native.buckets.find(bucket => bucket.disposition === disposition)?.count
      expect([count('delivered'), count('bounced')]).toEqual([delivered, 1])
      expect(native.rows.filter(row => !row.identityAvailable)).toMatchObject(pair.map(row => ({
        recipientStepId: row.recipientStepId, stepId: row.stepId, disposition: row.disposition,
        contactId: null, destination: null, displayName: null,
      })))
      expect(native.rows.filter(row => row.identityAvailable).map(row => row.destination).sort()).toEqual([c.to, d.to].sort())
      const report = await signed(campaign_id)
      const totals = { revision_id, recipients: 4, accepted: 4, delivered, bounced: 1, unresolved: 3 - delivered, queued: 0 }
      expect(report.issues[0].results).toMatchObject({ ...totals, accepted_recipients: 4 })
      expect(report.revision_history.rows).toMatchObject([{ ...totals, attempted: 4, attempts: 4 }])
      expect((await signed(future.campaign_id)).revision_history.rows).toMatchObject([
        { revision_id: revisionId, recipients: 8, cancellation_skips: 8, attempted: 0 },
        { revision_id: future.revision_id, recipients: 4, replacement_skips: 4, attempted: 0 },
      ])
      expect(await commitments() === original).toBe(true)
      expect(await rows("SELECT count(*) n FROM surviving_opt_outs WHERE reason='erasure-opt-out'")).toEqual([{ n: 2 }])
      expect(await rows(`SELECT count(*) n FROM audience_erasures
        WHERE subject_id IS NULL AND scope_json='{"channels":["email"]}'`)).toEqual([{ n: 1 }])
      expect(await rows('SELECT count(*) n FROM contacts')).toEqual([{ n: 2 }])
      expect(await rows('SELECT count(*) n FROM campaign_revision_candidates')).toEqual([{ n: 6 }])
      expect(await rows('SELECT count(*) n FROM woocommerce_flow_enrollments')).toEqual([{ n: 0 }])
      const control = { campaign_id: future.campaign_id, revision_id: revisionId }
      const evidence = await site.evidence(control)
      expect(evidence.steps).toMatchObject([1, 2].map(() => ({ checked: 0, pending: 0, unknown: 4, atDispatch: null })))
      expect((await site.tool('mango.issues.eligibility', control, 'reports:eligibility')).evidence).toEqual(evidence)
      expect(await site.status('mango.newsletter.report', { campaign_id }, 'campaigns:read')).toBe(403)
      const erased = await rows("SELECT * FROM recipient_steps WHERE destination='' ORDER BY id")
      expect(erased).toHaveLength(8)
      expect(new Set(erased.map(row => row.contact_identity_key)).size).toBe(6)
      expect(erased.every(row => row.provider_message_id === null && row.outbound_request_json === null &&
        row.lease_token === null && row.next_attempt_at === null)).toBe(true)
      const data = JSON.stringify([native, report, done, erased, await rows('SELECT * FROM provider_fact_inbox')])
      expect([survivorContactId, mergedContactId, a.to, b.to, a.messageId, b.messageId].some(value => data.includes(value))).toBe(false)
      expect(site.edge.behavior.attempts).toHaveLength(attempts)
      expect(site.marketing()).toHaveLength(4)
      return JSON.stringify(erased)
    }
    const retained = await verify(1)
    await site.notify(b, ['delivered', 'delivered'])
    await site.notify(c, ['delivered', 'delivered'])
    queues.release()
    await site.tick()
    expect(await verify(2) === retained).toBe(true)
    await rollback()
    expect(await verify(2) === retained).toBe(true)
    await upgrade()
    await site.tick()
    expect(await verify(2) === retained).toBe(true)
  })
})
