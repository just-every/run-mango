import { test, expect } from '@playwright/test'
import { encodeProviderReference } from '../../src/core/shared/provider-reference'
import { commit, error, newsletter, sendTime } from './agent-newsletter'

const report = 'mango.newsletter.report'
const scope = 'reports:read'

test('[RESULT-001][CAMP-007][SURFACE-007] page approved replacements after cancellation with no subscribers', async () => {
  const email = 'reader@example.test'
  await newsletter([email], async site => {
    const send_at = sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00'
    const first = await site.draft({ send_at })
    const { campaign_id } = first
    const base = '/api/campaigns/' + campaign_id
    const read = (args = {}) => site.tool(report, { campaign_id, ...args }, scope)
    const page = async (args = {}) => {
      // The door's own note says that a report can hold words from people outside the company.
      const { _notice, ...answer } = await read({ history_only: true, revision_limit: 1, ...args })
      expect(_notice).toContain('people outside the company')
      expect(Object.keys(answer)).toEqual(['revision_history'])
      return answer.revision_history
    }
    expect(await page()).toMatchObject({ campaign_id, rows: [], next_before_version: null })
    expect((await site.tool(report, {}, scope)).revision_history).toBeUndefined()
    expect(await site.status(report, { campaign_id, history_only: true }, 'campaigns:read')).toBe(403)
    for (const args of [{ history_only: true }, { before_version: 2 }, { campaign_id: 'missing', history_only: true },
      { campaign_id, revision_limit: 11 }, { campaign_id, revision_limit: 0 }, { campaign_id, before_version: 1.5 }]) {
      expect(error(await site.call(report, args, scope))).toBe('invalid_arguments')
    }
    expect((await site.send(commit(first))).result.structuredContent.scheduled).toBe(true)
    const times = [1, 2].map(days => Date.now() + days * 86400000)
    const replace = async (multi = false) => {
      const draft = await site.api(base + '/edit-schedule', 'POST', {})
      expect(draft).toMatchObject({ campaignId: campaign_id, kind: 'replacement' })
      const active = (await page()).rows[0]
      expect(active.active).toBe(true)
      expect(active.revision_id).not.toBe(draft.revisionId)
      await site.api('/api/campaign-revisions/' + draft.revisionId, 'PATCH', {
        emailSubject: 'Private replacement',
        ...(multi ? { steps: times.map(at => ({ channel: 'email', timezone: 'UTC', scheduledAt: new Date(at).toISOString(),
          sendByAt: new Date(at + 3600000).toISOString(), whyThisTime: 'Market hours' })) } : {}),
      })
      const approved = await site.api(base + '/approve', 'POST', {
        revisionId: draft.revisionId, idempotencyKey: crypto.randomUUID(),
      })
      expect(approved.status).toBe('scheduled')
      return draft.revisionId
    }
    const second = await replace()
    const cursor = (await page()).next_before_version
    expect(cursor).toBe(2)
    const third = await replace(true)
    await site.api(base + '/cancel', 'POST', {})
    await site.optOut(email)
    await site.reopen()
    const attempts = site.edge.behavior.attempts.length
    const full = await read({ offset: 99, limit: 1 })
    expect(full.list.contacts_by_status.subscribed ?? 0).toBe(0)
    expect(full.issues[0]).toMatchObject({ state: 'cancelled', results: { revision_id: third, cancellation_skips: 2 } })
    const skipped = { recipients: 1, attempted: 0, attempts: 0, first_attempt_at: null, first_dispatch_at: null,
      accepted: 0, first_accepted_at: null, last_delivered_at: null, approved_at: expect.any(String), skipped: 1 }
    expect(full.revision_history.rows).toMatchObject([
      { ...skipped, revision_id: third, version: 3, active: true, recipients: 2, skipped: 2, cancellation_skips: 2, replacement_skips: 0,
        first_scheduled_at: new Date(times[0]).toISOString(), last_scheduled_at: new Date(times[1]).toISOString() },
      { ...skipped, revision_id: second, version: 2, active: false, replacement_skips: 1, cancellation_skips: 0 },
      { ...skipped, revision_id: first.revision_id, version: 1, active: false, replacement_skips: 1, cancellation_skips: 0 },
    ])
    expect(JSON.stringify(full.revision_history)).not.toMatch(/Private replacement|audience|signup_cohort|contact_id|subject_line/)
    const latest = await page()
    const older = await page({ before_version: latest.next_before_version })
    const oldest = await page({ before_version: cursor })
    expect(older.next_before_version).toBe(cursor)
    expect(oldest.next_before_version).toBeNull()
    expect([...latest.rows, ...older.rows, ...oldest.rows]).toEqual(full.revision_history.rows)
    expect(await page({ before_version: 1 })).toMatchObject({ rows: [], next_before_version: null })
    // Legacy fixture only. Modern schedule edits fork once dispatch starts.
    // Preserve the original step and simulate a retained, retried handoff with
    // no first-attempt clock. All reconciliation goes through the webhook.
    const db = await site.database('DB')
    const at = Date.now()
    const source = await db.prepare(`UPDATE recipient_steps SET provider='sendgrid', attempt_count=2,
      transport_disposition='handoff-unknown', skip_reason=NULL, terminal_at=NULL, handoff_started_at=?
      WHERE campaign_id=? AND revision_id=? AND skip_reason='schedule-replaced'
      RETURNING id, idempotency_key`).bind(at, campaign_id, second).first()
    const compare = async () => (await site.tool('mango.issues.compare', { revisions: [
      { campaign_id, revision_id: second }, { campaign_id, revision_id: third },
    ] }, 'reports:comparison')).revisions
    // No attempt ledger or first check survives for this historical row.
    // The newer, multi-step schedule cannot substitute for the requested send.
    expect(await compare()).toMatchObject([{ revision_id: second, active: false, version: 2,
      total: { eligible_at_first_check: null, checked: 0, attempts: 2, first_attempt_window: null, outcome_gaps: 1,
        outcomes_complete: false, refusals: 0, handoff_unknown: 1, accepted_recipients: 0 } }, null])
    const old = () => page({ before_version: latest.next_before_version })
    const prior = { revision_id: second, active: false, attempts: 2, attempted: 1, recipients: 1,
      first_attempt_at: null, last_handoff_started_at: new Date(at).toISOString() }
    expect((await old()).rows).toMatchObject([{ ...prior, accepted: 0, delivered: 0, handoff_unknown: 1 }])
    const send = { to: email, messageId: crypto.randomUUID(), at, body: { custom_args: {
      mango_handoff_key: encodeProviderReference(source.idempotency_key),
      mango_recipient_step: encodeProviderReference(source.id),
    } } }
    await site.notify(send, ['delivered', 'delivered'])
    expect((await old()).rows).toMatchObject([{ ...prior, delivered_without_recorded_acceptance: 1 }])
    await site.notify(send, ['processed', 'processed'])
    expect(await compare()).toMatchObject([{ revision_id: second, active: false,
      total: { attempts: 2, accepted_recipients: 1, delivered: 1, handoff_unknown: 0,
        eligible_at_first_check: null, accepted_without_check: 1, accepted_after_pass: 0, outcomes_complete: false } }, null])
    const reconciled = await read()
    expect(reconciled.revision_history.rows).toMatchObject([latest.rows[0],
      { ...prior, accepted: 1, delivered: 1, handoff_unknown: 0, delivered_without_recorded_acceptance: 0 },
      oldest.rows[0]])
    expect(reconciled.issues[0].results).toEqual(full.issues[0].results)
    const serialized = JSON.stringify(reconciled.revision_history)
    expect([source.id, source.idempotency_key, send.messageId].some(value => serialized.includes(value))).toBe(false)
    expect(site.edge.behavior.attempts).toHaveLength(attempts)
    expect(site.marketing()).toHaveLength(0)
  })
})
