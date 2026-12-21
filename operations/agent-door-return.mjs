import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { APPROVAL, errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs'
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs'

test('upgrade .32 holds in place and isolate a retained Worker even during Stop', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  assert.ok(previous, 'Set MANGO_PREVIOUS_DIST to the unmodified .32 dist')
  const { protocol: c, database, migrate, returnTo, restart, stop } = await queueInstallation(t, { through: '0123' })
  await returnTo(previous)
  const read = () => c.tool('mango.newsletter.report', {})
  const draft = args => c.tool('mango.issues.draft', args)
  const proposal = subject => ({ subject, body_html: '<p>Local</p>', idempotency_key: randomUUID() })
  await c.adopt(heldPolicy())
  const { grant, revoke } = await revocableAccess(c)
  await revoke()
  const retired = () => c.tool('mango.newsletter.report', {}, grant)
  assert.equal((await retired()).status, 401)
  const reviewed = await read()
  const review = reviewed.result._meta['com.runeditrun/review'].id
  const reviews = async () => (await c.personJson('/agents/api/reviews')).reviews
  const [before] = await reviews()
  assert.equal(before.id, review)
  assert.equal(before.state, 'open')
  assert.equal(before.version, undefined)
  const approval = { ...autonomousPolicy(), reviewers: ['sponsor'],
    rules: [{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] }
  await c.adopt(approval)
  const args = proposal('Retain')
  const done = await draft(args)
  assert.equal((await c.decideApproval(done)).body.approval.state, 'executed')
  const original = (await draft(args)).result
  const pendingArgs = proposal('Leave closed')
  const pending = await draft(pendingArgs)
  const interrupted = await draft(proposal('Unknown effect'))
  const oldRead = await read()
  // Seed the persisted state at the crash boundary, before a result exists.
  const db = await database()
  const claimed = await db.prepare("UPDATE agent_door_approvals SET state='executing' WHERE id=? AND state='pending' RETURNING id")
    .bind(interrupted.result._meta[APPROVAL].id).first('id')
  assert.equal(claimed, interrupted.result._meta[APPROVAL].id)
  await migrate('0124')
  assert.equal(await db.prepare('SELECT version FROM agent_door_reviews WHERE id=?').bind(review).first('version'), 0)
  await migrate('0125')
  await restart()
  assert.equal((await retired()).status, 401)
  assert.deepEqual(await reviews(), [{ ...before, version: 0 }])
  const marked = await c.personRequest('/agents/api/reviews/' + review + '/reviewed', { method: 'POST', body: '{}' })
  assert.equal((await marked.json()).review.version, 1)
  for (const held of [pending, oldRead]) {
    const { body } = await c.decideApproval(held)
    assert.equal(body.approval.state, 'refused')
    assert.equal(body.approval.code, 'approval_unbound')
  }
  assert.equal((await c.decideApproval(interrupted)).body.approval.state, 'uncertain')
  assert.equal(errorCode(await draft(pendingArgs)), 'approval_unbound')
  const collected = (await draft(args)).result
  assert.deepEqual(collected.structuredContent, original.structuredContent)
  assert.equal(collected._meta['com.runeditrun/receipt'].id, original._meta['com.runeditrun/receipt'].id)
  const path = '/api/campaigns/' + original.structuredContent.campaign_id + '/review'
  const revision = async () => (await c.personJson(path)).revision
  const current = await revision()
  const active = await draft(proposal('Withdraw on Stop'))
  await stop()
  const retained = async () => {
    const d1 = await database()
    const tables = ['agent_door_approvals', 'agent_door_reviews', 'agent_door_calls', 'agent_door_usage',
      'agent_door_access_revocations', 'campaigns', 'campaign_revisions', 'recipient_steps']
    return Promise.all(tables.map(async name => (await d1.prepare('SELECT * FROM ' + name + ' ORDER BY rowid').all()).results))
  }
  const snapshot = await retained()
  assert.equal(snapshot[4].length, 1)
  assert.equal(snapshot[5].length, 1)
  assert.equal(snapshot[7].length, 0)
  assert.equal(snapshot[0].find(row => row.id === active.result._meta[APPROVAL].id).state, 'refused')
  await returnTo(previous, { onlyRead: path })
  assert.deepEqual(await revision(), current)
  for (const route of ['/mcp', '/agents', '/agents/api/approvals', '/agents/api/reviews/' + review + '/flag', '/api/rer/agent-policy']) {
    const response = await c.request(route, { method: route === '/agents' ? 'GET' : 'POST' })
    assert.equal(response.status, 503)
    assert.equal(await response.text(), 'Isolated')
  }
  await restart()
  assert.ok(JSON.stringify(await retained()) === JSON.stringify(snapshot), 'Retained evidence changed across isolation')
  assert.deepEqual(await revision(), current)
  assert.equal((await read()).status, 401)
})
