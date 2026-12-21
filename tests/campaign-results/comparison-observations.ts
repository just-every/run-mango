import { appendFile, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'

// Disposable, per-installation evidence. Never log message bodies, recipients,
// authority, provider IDs or links. Keep scripts distinct from edge observations.
export function observations(site, copy: string, signups: number) {
  const { transport, behavior } = site.edge
  expect(transport.map(row => row.kind)).toEqual(['sender check', ...Array(signups).fill('confirmation')])
  expect(transport.every(row => row.outcome === '202')).toBe(true)
  const scripts: { at: string; action: string }[] = []
  const submissions: { start: string; end: string; status: number; arrivals: number }[] = []
  const output = (name: string) => test.info().outputPath(copy + '-' + name)
  return {
    script(action: string) {
      scripts.push({ at: new Date().toISOString(), action })
    },
    signup(start: number, end: number, status: number, arrivals: number) {
      submissions.push({ start: new Date(start).toISOString(), end: new Date(end).toISOString(), status, arrivals })
    },
    async capture(action: string, revisions) {
      const start = Date.now()
      const snapshot = await site.tool('mango.issues.compare', { revisions }, 'reports:comparison')
      const at = new Date().toISOString()
      expect(new Date(snapshot.as_of).toISOString()).toBe(snapshot.as_of)
      expect(Date.parse(snapshot.as_of)).toBeGreaterThanOrEqual(start)
      expect(snapshot.as_of <= at).toBe(true)
      // Keep each snapshot before acting, even with the list-only reporter.
      await appendFile(output('decisions.jsonl'), JSON.stringify({ at, action, snapshot }) + '\n', { mode: 0o600 })
      return snapshot
    },
    async verify() {
      expect(transport).toHaveLength(behavior.attempts.length)
      for (const [i, row] of transport.entries()) {
        expect(Date.parse(row.arrived)).toBe(behavior.attempts[i].at)
        expect(Date.parse(row.replied)).toBeGreaterThanOrEqual(Date.parse(row.arrived))
      }
      await writeFile(output('transport.json'), JSON.stringify({ scripts, transport, submissions }), { mode: 0o600 })
    },
  }
}

// Only the owner reads the old Worker. Both queue consumers stay held.
// Reacquire D1 after each rebind, and compare privately without logging rows.
export async function isolatedReturn(site, issue, rollback, upgrade) {
  site.queues.hold()
  const evidence = await site.evidence(issue)
  const attempts = site.edge.behavior.attempts.length
  const snapshot = async () => {
    const db = await site.database('DB')
    expect(await db.prepare(`SELECT count(*) n FROM recipient_steps WHERE
      transport_disposition IN ('queued','handoff-unknown') OR lease_token IS NOT NULL`).first('n')).toBe(0)
    expect(await db.prepare('SELECT count(*) n FROM welcome_runs').first('n')).toBe(0)
    expect((await db.prepare('SELECT * FROM pragma_foreign_key_check').all()).results).toEqual([])
    const tables = ['recipient_steps', 'delivery_facts', 'campaign_approval_requests', 'external_cost_facts',
      'bs_settings', 'agent_door_state', 'agent_door_access_revocations', 'agent_door_audit',
      'agent_door_usage', 'agent_door_calls', 'agent_door_approvals', 'consent_evidence', 'contact_suppressions']
    return JSON.stringify(await Promise.all(tables.map(async table =>
      (await db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results)))
  }
  const before = await snapshot()
  await rollback()
  expect(await site.evidence(issue)).toEqual(evidence)
  await upgrade()
  expect(await snapshot() === before).toBe(true)
  expect(site.edge.behavior.attempts).toHaveLength(attempts)
  site.queues.release()
}
