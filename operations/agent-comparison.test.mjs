import assert from 'node:assert/strict'
import { test } from 'node:test'
import { accessToken, autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs'
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs'

test('comparison discovery, decisions and approved retries require current independent access', async t => {
  const { protocol: c, restart, stop } = await queueInstallation(t)
  const scope = 'reports:comparison', name = 'mango.issues.compare'
  const args = { campaign_id: 'missing', revision_id: 'unapproved' }
  const grant = async overrides => ({ token: await accessToken(c, { scope, ...overrides }) })
  const names = async auth => (await c.mcp('tools/list', {}, auth)).result.tools.map(t => t.name)
  const read = async (options = {}, input = args) => c.tool(name, { revisions: [input] }, { ...await grant(), ...options })
  function denied(answer, code) {
    assert.equal(errorCode(answer), code)
    assert.equal(answer.result?.structuredContent, undefined)
    assert.equal(answer.result?._meta?.['com.runeditrun/receipt'], undefined)
  }
  await c.adopt(autonomousPolicy())
  const old = await grant({ scope: 'reports:eligibility reports:read campaigns:delegate campaigns:read flows:read preferences:read' })
  assert.ok(!(await names(old)).includes(name))
  assert.deepEqual(await names(await grant()), [name])
  denied(await read(old), 'insufficient_scope')
  denied(await read(await grant({ aud: 'https://elsewhere.invalid/mcp' })), 'unauthenticated')
  denied(await read({}, { ...args, recipient_id: 'outside' }), 'invalid_arguments')
  for (const revisions of [[], [args, args], [args, { ...args, revision_id: 'two' }, { ...args, revision_id: 'three' }]]) {
    denied(await c.tool(name, { revisions }, await grant()), 'invalid_arguments')
  }
  await c.adopt(heldPolicy())
  const review = await read()
  assert.equal(review.decision.disposition, 'review')
  assert.deepEqual(review.result.structuredContent.revisions, [null])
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
})
