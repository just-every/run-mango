import { createRequire } from 'node:module'
import { test, expect } from '@playwright/test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { migrate } from '../prior-approval/fixture'
import { dispatch, fixedNow, recipient, seedCampaign } from './fixtures'
import { newsletterDesk } from '../../src/core/features/agent-door/newsletter-desk'
import { newsletterReport } from '../../src/core/features/agent-door/newsletter-report'
import { createCampaignResultRepository } from '../../src/core/features/campaigns/result-repository'
import { CampaignStatusPill } from '../../src/core/features/campaigns/ui/campaign-status-pill'
import { StepResults } from '../../src/core/features/campaigns/ui/step-results'
import { overallResult } from '../../src/core/features/campaigns/ui/result-copy'
import { stepStateLabel } from '../../src/core/features/campaigns/result-model'
import { newsletterComparison } from '../../src/core/features/insights/newsletter-comparison'
import { createDatabase } from '../../src/core/platform/db/client'
import type { Step } from '../../src/core/app/client/lib/types'
import type { Platform } from '../../src/core/shared/platform'
import type { ToolContext } from '../../src/vendor/base/agent-door/index'

const require = createRequire(import.meta.url)
const { Miniflare } = createRequire(require.resolve('wrangler/package.json'))('miniflare')

// The tool returns unknown. Name only the fields needed to select the records under test.
type Issue = { campaign_id: string; state: string; results: { revision_id: string }; still_open: { says: string } }
type Page = { issues: Issue[]; next_offset: number | null; revision_history?: { rows: unknown[] } }

// The read uses the database, configuration and a caller label. Omit the runtime
// for write decisions, sessions, jobs and transports so an unexpected use fails.
const reports = (db: D1Database) => {
  const config = { publicBaseUrl: new URL('http://127.0.0.1'), emailHandoffsPerMinute: 10,
    modules: { ai: { enabled: false }, sms: { enabled: false } } }
  const desk = newsletterDesk({ database: createDatabase(db), config } as Platform, undefined!)
  const tool = newsletterReport(() => desk)
  const context = { agent: { id: 'reader', name: 'Local reader' } } as ToolContext
  return async (args = {}) => (await tool.run(args, context)).result as Page
}

const delivered = { disposition: 'delivered', outcome: 'accepted', accepted: true }
const lost = { disposition: 'handoff-unknown', outcome: 'unknown' }
const expired = { disposition: 'failed', outcome: 'unknown', code: 'outcome-unconfirmed' }
const refused = { disposition: 'failed', outcome: 'rejected', code: 'provider_rejected' }
const started = new Date(+fixedNow + 3600000)
type Copy = { disposition: string; outcome: string | null; code?: string; accepted?: boolean; provider?: string; until?: Date }

async function issue(db: D1Database, id: string, state: string, copies: Copy[], legacy = false) {
  const { revisionId } = await seedCampaign(db, id, state)
  await dispatch(db, id)
  const at = +fixedNow, n = copies.length
  await db.batch([
    db.prepare('UPDATE campaign_revisions SET approved_at=? WHERE id=?').bind(at, revisionId),
    db.prepare('UPDATE step_dispatches SET started_at=?, state=?, completed_at=? WHERE revision_id=?')
      .bind(+started, state, state === 'completed' ? +started + 60000 : null, revisionId),
    db.prepare(`INSERT INTO campaign_approval_requests
      (idempotency_key,campaign_id,revision_id,revision_digest,write_token,operator_id,approved_at,created_at)
      VALUES (?,?,?,'saved','fixture','fixture',?,?)`).bind(id, id, revisionId, at, at),
    db.prepare(`INSERT INTO campaign_audiences
      (id,revision_id,as_of_at,candidate_count,excluded_count,eligible_count,exclusions,created_at,updated_at)
      VALUES (?,?,?,?,0,?,'{}',?,?)`).bind(id, revisionId, at, n, n, at, at),
    db.prepare(`INSERT INTO campaign_audience_channel_counts
      (id,audience_id,channel,recipient_step_count,eligible_contact_count,created_at,updated_at)
      VALUES (?,?,'email',?,?,?,?)`).bind(id, id, n, legacy ? null : n, at, at),
  ])
  for (const { disposition, outcome, code, accepted, provider = 'sendgrid', until } of copies) {
    const row = await recipient(db, id, 1, disposition, null, {
      provider, attemptCount: 1, firstAttemptAt: started, lastErrorCode: code, reconcileUntil: until,
      providerAcceptedAt: accepted ? started : null, deliveredAt: disposition === 'delivered' ? started : null,
    })
    if (outcome) await db.prepare(`INSERT INTO external_cost_facts
      (id,campaign_id,recipient_step_id,provider,operation,model_or_channel,billable_units,outcome,occurred_at,created_at)
      VALUES (?,?,?,?,'provider-handoff','email',1,?,?,?)`).bind(row, id, row, provider, outcome, +started, +started).run()
  }
}

// Place the observation between the real queue and detail reads. Return each batch untouched.
async function acrossUpdate(db: D1Database, campaign_id: string, update: () => Promise<unknown>) {
  let changed = false
  const read = reports(new Proxy(db, { get(target, name) {
    if (name === 'batch') return async (statements: D1PreparedStatement[]) => {
      const rows = await target.batch<{ revision?: string }>(statements)
      if (!changed && rows[0].results[0]?.revision === campaign_id + '-revision') {
        changed = true
        await update()
      }
      return rows
    }
    const value = Reflect.get(target, name, target)
    return typeof value === 'function' ? value.bind(target) : value
  } }))
  const report = await read({ campaign_id })
  expect(changed).toBe(true)
  return report
}

test('[RESULT-001][SEND-007][SEND-008] take over a newsletter and revisit its original revision', async ({}, info) => {
  const worker = new Miniflare({ host: '127.0.0.1', port: 0, cf: false, telemetry: { enabled: false },
    resourcePersistencePath: info.outputPath('db'), workers: [{ config: {
      name: 'issue-reading', type: 'worker', compatibilityDate: '2026-08-31',
      manifest: { mainModule: 'index.js', modules: { 'index.js': { type: 'esm', contents: 'export default {}' } } },
      env: { DB: { type: 'd1', id: 'issues' } },
    } }] })
  try {
    const db = await worker.getD1Database('DB') as D1Database
    await migrate(db)
    await issue(db, 'market', 'dispatching', [delivered, { ...lost, accepted: true }])
    await issue(db, 'winter', 'completed', [expired, refused, delivered].map(copy => ({ ...copy, provider: 'resend' })))
    await issue(db, 'summer', 'completed', [refused])
    await issue(db, 'harvest', 'completed', [{ ...expired, provider: 'resend' }])
    await issue(db, 'autumn', 'completed', [{ ...delivered, outcome: null }])
    await issue(db, 'spring', 'completed', [delivered], true)
    await issue(db, 'morning', 'completed', [{ ...delivered, accepted: false, outcome: 'unknown' }])
    await issue(db, 'evening', 'completed', [{ ...delivered, disposition: 'accepted' }])
    await issue(db, 'relay', 'dispatching', [{ ...lost, provider: 'rer' }])
    const until = new Date((Math.ceil(Math.max(+started, Date.now()) / 60000) + 60) * 60000)
    for (const id of ['timed', 'disconnected']) await issue(db, id, 'dispatching', [{ ...lost, provider: 'resend', until }])
    await db.prepare(`INSERT INTO campaign_channel_pauses
      (id,campaign_id,revision_id,channel,reason,detail,paused_at,resume_check_at,created_at,updated_at)
      VALUES ('hold','disconnected','disconnected-revision','email','reconciliation-authority','unavailable',?1,?1,?1,?1)`)
      .bind(+started).run()
    const read = reports(db)
    const newest = await read({ limit: 6 })
    expect(newest.next_offset).toBe(6)
    const older = await read({ limit: 6, offset: newest.next_offset })
    expect(older.next_offset).toBeNull()
    const list = [...newest.issues, ...older.issues]
    const detail = async (campaign_id: string) => {
      const { issues: [item], revision_history } = await read({ campaign_id })
      expect(item.results.revision_id).toBe(campaign_id + '-revision')
      expect(revision_history?.rows[0]).toMatchObject({ active: true, version: 1, revision_id: item.results.revision_id })
      expect(item.still_open).toEqual(list.find(row => row.campaign_id === campaign_id)?.still_open)
      return item
    }
    const first = await detail('market')
    expect(first).toMatchObject({ state: 'dispatching', still_open: { copies_waiting: 0, copies_leaving: 0,
      copies_unknown: 1, rest_finished: true, look_again_at: null, unknown_can_change: 'only_on_provider_report',
      outcomes_complete: true }, results: { recipients: 2, accepted: 2, delivered: 1, accepted_handoff_unknown: 1, unresolved: 1 } })
    expect.soft(first.still_open.says).toMatch(/still dispatching|remains open/i)
    expect.soft(first.still_open.says).toMatch(/read.+again.+evidence/i)
    const database = createDatabase(db)
    const native = async (item: Issue) => {
      const results = await createCampaignResultRepository(database).results(item.campaign_id, item.results.revision_id, item.state)
      const steps: Step[] = [{ id: item.campaign_id + '-step-1', revisionId: item.results.revision_id, sequence: 1,
        channel: 'email', timezone: 'UTC', whyThisTime: 'Saved schedule',
        scheduledAt: started.toISOString(), sendByAt: new Date(+fixedNow + 8 * 3600000).toISOString() }]
      return { badge: renderToStaticMarkup(createElement(CampaignStatusPill, { state: item.state, results })), step: stepStateLabel(results.steps[0]),
        details: renderToStaticMarkup(createElement(StepResults, { results, steps, now: +started })),
        summary: overallResult(results, steps, new Set(), false, value => value) }
    }
    const screen = await native(first)
    expect.soft(screen.badge).toMatch(/open.*1 unclear/i)
    expect(screen.step).toBe('1 handoff unclear')
    expect.soft(screen.summary).toContain('No copies remain to send in 1 of 1 steps.')
    expect(screen.summary).toMatch(/1 confirmed delivery.*may have arrived.*do not resend.*recheck.*revision/i)

    const relay = await detail('relay'), offline = await detail('disconnected'), timed = await detail('timed')
    expect(relay.still_open).toMatchObject({ unknown_can_change: 'no', look_again_at: null,
      says: expect.stringMatching(/still dispatching.*no later answer.*stop checking for that reply.*owner.*do not resend/i) })
    expect(offline.still_open).toMatchObject({ unknown_can_change: 'when_mail_account_is_restored', look_again_at: null,
      says: expect.stringMatching(/original account.*read.*again.*original account is back.*evidence/i) })
    const offlineStep = (await native(offline)).details
    expect.soft(offlineStep).toMatch(/original mail account.*owner.*recheck.*evidence/i)
    expect.soft(offlineStep).not.toContain('No copy waits for it any more')
    const next = new Date(+until + 60000).toISOString()
    expect(timed.still_open).toMatchObject({ unknown_can_change: 'until_unknown_settles_by', unknown_settles_by: until.toISOString(),
      look_again_at: next, says: expect.stringContaining(next) })
    const accepted = await detail('evening')
    expect(accepted.results).toMatchObject({ accepted: 1, unresolved: 1, handoff_unknown: 0, delivered: 0 })
    expect(accepted.still_open).toMatchObject({ look_again_at: null, unknown_can_change: null, outcomes_complete: true,
      says: expect.stringMatching(/no delivery is confirmed.*handoff.*read.*again.*evidence/i) })

    const mixed = await detail('winter'), refusal = await detail('summer')
    expect(mixed.results).toMatchObject({ delivered: 1, failed: 2, outcome_unconfirmed: 1, handoff_unknown: 0,
      failure_reasons: [{ code: 'outcome_unconfirmed', count: 1 }, { code: 'provider_refused', count: 1 }] })
    const [records] = await newsletterComparison(database, [{ campaign_id: 'winter', revision_id: 'winter-revision' }])
    expect(records?.total).toMatchObject({ attempts: 3, recorded_outcomes: 3, refusals: 1, unknown_outcomes: 1, outcome_gaps: 0 })
    expect.soft(mixed.still_open.says).toMatch(/lookup.*may have arrived/i)
    const mixedScreen = await native(mixed)
    expect.soft(mixedScreen.badge).toMatch(/>Completed</)
    expect.soft(mixedScreen.step).toBe('Mixed outcomes')
    expect(mixedScreen.details).toContain('Only the Delivered count confirms delivery.')
    expect(mixedScreen.details).toContain('outcome-unconfirmed')
    expect.soft(mixedScreen.summary).toMatch(/lookup.*may have arrived/i)
    expect(refusal.results).toMatchObject({ failed: 1, outcome_unconfirmed: 0, failure_reasons: [{ code: 'provider_refused', count: 1 }] })
    expect.soft(refusal.still_open.says).not.toEqual(mixed.still_open.says)
    const expiredOnly = await detail('harvest')
    for (const item of [refusal, expiredOnly]) {
      expect(item).toMatchObject({ state: 'completed', results: { recipients: 1, delivered: 0, failed: 1 },
        still_open: { rest_finished: true, copies_unknown: 0, look_again_at: null, outcomes_complete: true } })
    }
    expect(refusal.still_open.says).toMatch(/failure_reasons.*provider_refused/i)
    expect(refusal.still_open.says).not.toMatch(/lookup|outcome_unconfirmed/)
    expect(expiredOnly.results).toMatchObject({ outcome_unconfirmed: 1, failure_reasons: [{ code: 'outcome_unconfirmed', count: 1 }] })
    expect(expiredOnly.still_open.says).toMatch(/lookup.*once in failed.*may have arrived.*owner.*do not resend.*evidence/i)

    const gap = await detail('autumn'), old = await detail('spring')
    expect(gap).toMatchObject({ results: { delivered: 1, failed: 0 }, still_open: { outcome_gaps: 1, outcomes_complete: false } })
    expect.soft(gap.still_open.says).toMatch(/1 confirmed delivery/i)
    const gapScreen = await native(gap)
    expect.soft(gapScreen.badge).toMatch(/>Completed</)
    expect(gapScreen.summary).toMatch(/1 confirmed delivery.*gap adds no copies or failures/i)
    expect(old.still_open).toMatchObject({ outcome_gaps: 0, outcomes_complete: false })
    for (const item of [old, gap]) expect(item.still_open.says).toMatch(/owner.*do not resend/i)

    const args = { campaign_id: first.campaign_id }
    const [partial] = (await acrossUpdate(db, first.campaign_id, () => db.prepare(
      `UPDATE recipient_steps SET transport_disposition='delivered',delivered_at=?
        WHERE revision_id=? AND transport_disposition='handoff-unknown'`).bind(+started + 60000, first.results.revision_id).run())).issues
    expect(partial).toMatchObject({ still_open: { copies_unknown: 1 }, results: { handoff_unknown: 0, delivered: 2 } })
    expect.soft(partial.still_open.says).toMatch(/read.*same revision.*again|reread.*revision/i)
    const [between] = (await read(args)).issues
    expect(between).toMatchObject({ state: 'dispatching', results: { delivered: 2 }, still_open: {
      rest_finished: true, copies_unknown: 0, look_again_at: null, says: expect.stringMatching(/still dispatching.*keep it open/i) } })
    expect((await native(between)).badge).toContain('>Open<')
    await db.batch([
      db.prepare("UPDATE campaigns SET state='completed' WHERE id=?").bind(first.campaign_id),
      db.prepare("UPDATE step_dispatches SET state='completed', completed_at=? WHERE revision_id=?").bind(+started + 60000, first.results.revision_id),
    ])
    const [later] = (await read(args)).issues
    expect(later).toMatchObject({ state: 'completed', results: { revision_id: first.results.revision_id, delivered: 2, accepted: 2 },
      still_open: { copies_unknown: 0, outcomes_complete: true, look_again_at: null } })
    expect.soft(later.still_open.says).toMatch(/2 confirmed deliveries/i)
    expect(await db.prepare('SELECT sum(attempt_count) AS n FROM recipient_steps WHERE campaign_id=?').bind('market').first('n')).toBe(2)

    const early = await detail('morning')
    expect(early.results).toMatchObject({ accepted: 0, delivered: 1, delivered_without_recorded_acceptance: 1 })
    const crossing = await acrossUpdate(db, 'morning', () => db.prepare(
      "UPDATE recipient_steps SET provider_accepted_at=? WHERE campaign_id='morning'").bind(+started + 60000).run())
    expect(crossing.revision_history?.rows[0]).toMatchObject({ accepted: 0, delivered: 1 })
    expect(crossing.issues[0]).toMatchObject({ results: { accepted: 1, delivered: 1 },
      still_open: { says: expect.stringMatching(/disagree.*reread.*same revision.*do not resend/i) } })
    const [settled] = (await read({ campaign_id: 'morning' })).issues
    expect(settled.results).toMatchObject({ accepted: 1, delivered: 1, delivered_without_recorded_acceptance: 0 })
    expect(settled.still_open.says).toMatch(/1 confirmed delivery/i)
  } finally {
    await worker.dispose()
  }
})
