import { expect } from '@playwright/test'
import { commit, newsletter } from './agent-newsletter'
import { control, enable } from './welcome'
import { checkBoundary, series } from './welcome-frequency'
import { withWorkerBuilds } from './worker-builds'

const day = 86400000
const timeout = 30000

export async function mixedHistory() {
  const previous = process.env.MANGO_PREVIOUS_DIST
  if (previous) await withWorkerBuilds(previous, exercise, { readers: [] })
  else await newsletter([], exercise)
}

async function exercise(site, upgrade?, rollback?) {
  const email = 'returning@example.test'
  const { revision_id, activate, read } = await series(site)
  expect(await control(site,revision_id,1)).toMatchObject({applied:true,state:'paused'})
  await site.signup(email)
  await site.waitForHandoff()
  const earlier = await site.draft()
  expect((await site.send(commit(earlier))).result.structuredContent.recipients).toBe(1)
  await site.tick()
  const db = await site.database('DB')
  const handoff = () => db.prepare('SELECT handed_off_at FROM recipient_steps WHERE revision_id=?')
    .bind(earlier.revision_id).first('handed_off_at')
  await expect.poll(handoff,{timeout}).toBeGreaterThan(0)
  const occurred = await handoff()
  await checkBoundary(db,occurred,day)
  await checkBoundary(db,occurred,2*day)
  const later = await site.draft({subject:'Next issue'})
  expect(later.eligible_recipients).toBe(0)
  // Advance just the previous occurrence in disposable storage.
  await db.prepare(`UPDATE recipient_steps SET handed_off_at=handed_off_at-?,
    provider_accepted_at=provider_accepted_at-? WHERE revision_id=?`).bind(2*day,2*day,earlier.revision_id).run()
  const current = await site.review(later.campaign_id)
  expect(current.eligible_recipients).toBe(1)
  site.edge.loseResponseFor(email)
  await site.policy([{id:'ordinary',class:'*',do:'autonomous'},
    {id:'ask',class:'external',do:'approval',approver:['sponsor'],wait:'PT1H'}])
  const args = commit(current)
  const held = await site.send(args)
  expect(held.result.resultType).toBe('input_required')
  expect((await site.decide(held)).body.approval.state).toBe('executed')
  const scheduled = (await site.send(args)).result
  expect(scheduled.structuredContent.recipients).toBe(1)
  const receipt = 'com.runeditrun/receipt'
  expect(scheduled._meta[receipt].decision_id).toBe(held.decision.id)
  await site.tick()
  await expect.poll(async () => db.prepare(`SELECT attempt_count,handed_off_at,provider_accepted_at,delivered_at
    FROM recipient_steps WHERE revision_id=? AND transport_disposition='handoff-unknown' AND lease_token IS NULL`)
    .bind(current.revision_id).first(),{timeout}).toEqual({
    attempt_count:1,handed_off_at:null,provider_accepted_at:null,delivered_at:null,
  })
  expect(await db.prepare('SELECT count(*) n FROM delivery_facts').first('n')).toBe(0)
  expect(site.marketing().map(send=>send.outcome)).toEqual(['accepted','lost'])
  const lost = site.marketing()[1]
  if (upgrade) await upgrade()
  else await site.reopen()
  const draft = await site.draft()
  expect(draft.eligible_recipients).toBe(0)
  await activate(true)
  await site.tick()
  await expect.poll(async ()=>(await read()).steps[0],{timeout}).toMatchObject({frequency_exits:1,skipped:1})
  await site.tick()
  expect((await read()).steps[1]).toMatchObject({earlier_exits:1})
  expect(site.marketing()).toHaveLength(2)
  await site.notify(lost,['processed','delivered'])
  const evidence = await site.evidence(current)
  expect(evidence).toMatchObject({atApproval:1,steps:[{atDispatch:1,recordedAcceptances:1}]})
  await enable(site,null)
  expect((await read()).state).toBe('retired')

  if (rollback) {
    const snapshot = async () => {
      const db = await site.database('DB')
      expect(await db.prepare(`SELECT count(*) n FROM recipient_steps
        WHERE transport_disposition IN ('queued','handoff-unknown')`).first('n')).toBe(0)
      expect(await db.prepare("SELECT count(*) n FROM welcome_runs WHERE state<>'retired'").first('n')).toBe(0)
      const tables = ['recipient_steps','campaign_approval_requests','welcome_runs','delivery_facts',
        'external_cost_facts','agent_door_calls','agent_door_usage','agent_door_audit','lifecycle_audit_entries']
      return JSON.stringify(await Promise.all(tables.map(async table =>
        (await db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all()).results)))
    }
    // No scheduler or agent calls on the old build. Hold both queues and
    // inspect only the original owner's evidence until the candidate returns.
    site.queues.hold()
    const before = await snapshot()
    await rollback()
    expect(await site.evidence(current)).toEqual(evidence)
    await upgrade()
    expect((await snapshot()) === before).toBe(true)
    site.queues.release()
    const collected = (await site.send(args)).result
    expect(collected.structuredContent).toEqual(scheduled.structuredContent)
    expect(!!scheduled._meta[receipt].id).toBe(true)
    expect(JSON.stringify(collected._meta[receipt]) === JSON.stringify(scheduled._meta[receipt])).toBe(true)
    await site.tick()
    expect((await read()).state).toBe('retired')
    expect(site.marketing()).toHaveLength(2)
  }
}
