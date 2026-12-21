import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accessToken, autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs'
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs'

test('comparison discovery, decisions and approved retries require current independent access', async t => {
  const { protocol: c, restart, stop, database, returnTo } = await queueInstallation(t)
  const scope = 'reports:comparison', name = 'mango.issues.compare'
  const args = { campaign_id: 'missing', revision_id: 'unapproved' }
  const grant = async overrides => ({ token: await accessToken(c, { scope, ...overrides }) })
  const tools = async auth => (await c.mcp('tools/list', {}, auth)).result.tools
  const read = async (options = {}, input = args) => c.tool(name, { revisions: [input] }, { ...await grant(), ...options })
  function denied(answer, code) {
    assert.equal(errorCode(answer), code)
    assert.equal(answer.result?.structuredContent, undefined)
    assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
  }
  await c.adopt(autonomousPolicy())
  const old = await grant({ scope: 'reports:eligibility reports:read campaigns:delegate campaigns:read flows:read preferences:read confirmations:read' })
  assert.ok(!(await tools(old)).some(tool => tool.name === name))
  const listed = await tools(await grant())
  assert.deepEqual(listed.map(tool => tool.name), [name])
  const limit = listed[0].inputSchema.properties.revisions.maxItems
  const oversized = Array.from({ length: limit + 1 }, (_, i) => ({ ...args, revision_id: String(i) }))
  denied(await read(old), 'insufficient_scope')
  denied(await read(await grant({ aud: 'https://elsewhere.invalid/mcp' })), 'unauthenticated')
  denied(await read({}, { ...args, recipient_id: 'outside' }), 'invalid_arguments')
  for (const revisions of [[], [args, args], oversized]) {
    denied(await c.tool(name, { revisions }, await grant()), 'invalid_arguments')
  }
  await c.adopt(heldPolicy())
  const review = await read()
  assert.equal(review.decision.disposition, 'review')
  assert.deepEqual(review.result.structuredContent.revisions, [null])
  const three = [args, { ...args, revision_id: 'two' }, { ...args, revision_id: 'three' }]
  const batch = await c.tool(name, { revisions: three }, await grant())
  assert.equal(batch.decision.disposition, 'review')
  assert.deepEqual(batch.result.structuredContent.revisions, [null, null, null])
  const policy = { ...autonomousPolicy(), rules: [{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] }
  await c.adopt(policy)
  const { grant: original, revoke } = await revocableAccess(c, scope)
  const pending = await read(original)
  assert.equal(pending.result.resultType, 'input_required')
  assert.equal(pending.result.structuredContent, undefined)
  const retry = { requestState: pending.result.requestState }
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed')
  await restart()
  const approved = await read(retry)
  assert.equal(approved.result._meta['com.runeditrun/receipt'].decision_id, pending.decision.id)
  assert.deepEqual(approved.result.structuredContent.revisions, [null])
  denied(await read(retry, { ...args, revision_id: 'different' }), 'invalid_arguments')
  denied(await read({ ...old, ...retry }), 'insufficient_scope')
  // A withdrawal at the final reread audit must withhold both counts and receipt.
  const db = await database()
  const exp = Math.floor(Date.now() / 1000) + 240
  await db.prepare(`CREATE TRIGGER retire_comparison_poll AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed' BEGIN
    INSERT INTO agent_door_access_revocations
      SELECT json_extract(saved,'$.businessAuthority.issuer'), json_extract(saved,'$.businessAuthority.origin'),
        json_extract(saved,'$.businessAuthority.business'), json_extract(saved,'$.businessAuthority.installation'),
        'comparison-poll', ${exp} FROM agent_door_approvals WHERE state='executed';
    END`).run()
  denied(await read({ ...retry, ...await grant({ jti: 'comparison-poll', exp }) }), 'unauthenticated')
  await db.prepare('DROP TRIGGER retire_comparison_poll').run()
  assert.deepEqual((await read(retry)).result._meta['com.runeditrun/receipt'], approved.result._meta['com.runeditrun/receipt'])
  // Start an erasure between the successful query and the final response.
  // Only the disposable D1 has this timing trigger.
  await db.prepare(`CREATE TRIGGER fence_comparison AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed' BEGIN
    INSERT INTO audience_erasures(reference,state,scope_json,requested_at)
      VALUES('comparison-fence','pending','{}',0);
    END`).run()
  denied(await read(retry), 'insufficient_scope')
  await db.prepare('DROP TRIGGER fence_comparison').run()
  await db.prepare("UPDATE audience_erasures SET state='complete',completed_at=1 WHERE reference='comparison-fence'").run()
  await revoke()
  await restart()
  denied(await read(original), 'unauthenticated')
  denied(await read(retry), 'approval_authority_lost')
  const next = await read()
  assert.equal((await c.decideApproval(next)).body.approval.state, 'executed')
  const resumed = { requestState: next.result.requestState }
  const pause = async paused => assert.equal((await c.personRequest('/agents/api/pause',
    { method: 'POST', body: JSON.stringify({ paused }) })).status, 200)
  await pause(true)
  denied(await read(resumed), 'agents_paused')
  await pause(false)
  await restart()
  denied(await read(resumed), 'approval_authority_lost')
  denied(await read(retry), 'approval_authority_lost')
  const audit = await c.personJson('/agents/api/audit')
  assert.ok(audit.rows.some(row => row.tool === name && row.decision === 'review'))
  assert.ok(audit.rows.some(row => row.replay_of === pending.decision.id))
  await c.adopt(policy, { paused: true })
  denied(await read(), 'agents_paused')
  await c.adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] })
  denied(await read(), 'policy_blocked')
  await c.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [c.consent] } })
  denied(await read(), 'unauthenticated')
  await stop()
  denied(await read(await grant({ consent: crypto.randomUUID() })), 'unauthenticated')

  const previous = process.env.MANGO_PREVIOUS_DIST
  if (previous) {
    const inspect = '/api/audience/landing-pages'
    const pages = await c.personJson(inspect)
    const retained = async () => {
      const d1 = await database()
      const tables = ['bs_settings', 'agent_door_state', 'agent_door_access_revocations',
        'agent_door_approvals', 'agent_door_audit', 'agent_door_usage', 'agent_door_calls']
      return JSON.stringify(await Promise.all(tables.map(async table =>
        (await d1.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results)))
    }
    const before = await retained()
    await returnTo(previous, { onlyRead: inspect })
    assert.deepEqual(await c.personJson(inspect), pages)
    assert.equal((await read()).status, 503)
    assert.equal((await read(retry)).status, 503)
    assert.equal((await c.request('/subscribe', { method: 'POST' })).status, 503)
    await restart()
    assert.ok(await retained() === before, 'Stopped comparison authority changed across isolated undo')
    denied(await read(retry), 'unauthenticated')
  }
})
