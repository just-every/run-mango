import { verifyHandover } from './fixtures/segment-handover.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { accessToken, autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs'
import { queueInstallation } from './fixtures/agent-queues.mjs'

const manage = 'mango.segments.manage', inspect = 'mango.segments.preview'
const key = () => ({ idempotency_key: randomUUID() })
const definition = value => ({ name: 'Market readers', exclusions: [], inclusion: { version: 1, operator: 'all',
  predicates: [{ sourceType: 'contact', field: 'tags', comparator: 'contains', value }] } })
const create = { action: 'create', definition: definition('weekly'), ...key() }
const edit = ({ segment_id, revision }, tag) => ({ action: 'edit', segment_id, revision, definition: definition(tag), ...key() })
const standard = { class: 'standard', facts: { measure: 1 } }
const approval = { ...autonomousPolicy(), rules: [{ id: 'sign', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] }

test('one Business delegation, exact segment changes and retained reversals across restart and withdrawal', async t => {
  const { protocol: c, database, restart, stop } = await queueInstallation(t)
  await c.adopt(autonomousPolicy())
  const grant = async (scope, extra = {}) => ({ token: await accessToken(c, { scope, ...extra }) })
  const scope = 'segments:read segments:write campaigns:write campaigns:read'
  const manager = await grant(scope)
  const names = async who => (await c.mcp('tools/list', {}, who)).result.tools.map(tool => tool.name)
  assert.deepEqual(await names(manager), ['mango.audiences.list', 'mango.issues.discard', 'mango.issues.draft', 'mango.issues.review', manage, inspect, 'mango.switchon.load', 'mango.switchon.read', 'mango.switchon.record'])
  const change = args => c.tool(manage, args, manager)
  const preview = segment_id => c.tool(inspect, { segment_id }, manager)
  const staff = async () => (await c.personJson('/api/audience/segments')).segments
  const post = async (path, body, status = 200, method = 'POST') => {
    const response = await c.personRequest(path, { method, body: JSON.stringify(body) })
    assert.equal(response.status, status)
    return response.json()
  }
  const read = async answer => {
    const a = await answer
    assert.equal(errorCode(a), null)
    assert.ok(a.result.structuredContent)
    return a.result.structuredContent
  }
  for (const narrow of ['campaigns:write campaigns:send campaigns:delegate', 'segments:read', 'reports:read']) {
    assert.equal((await c.tool(manage, create, await grant(narrow))).status, 403)
  }
  assert.equal((await c.tool(inspect, { definition: create.definition }, await grant('segments:write'))).status, 403)
  for (const tool of ['schedule', 'delegate', 'cancel']) assert.equal((await c.tool('mango.issues.' + tool, {}, manager)).status, 403)
  assert.equal((await c.mcp('tools/list', {}, await grant(scope, { aud: c.origin + '/wrong' }))).status, 401)
  for (const field of ['email', 'id', 'displayName', 'unknown']) {
    const invalid = definition('weekly')
    invalid.inclusion.predicates[0].field = field
    assert.equal(errorCode(await change({ ...create, definition: invalid, ...key() })), 'invalid_arguments')
  }
  const empty = { ...create.definition, inclusion: { version: 1, operator: 'all', predicates: [] } }
  assert.equal(errorCode(await change({ ...create, definition: empty, ...key() })), 'invalid_arguments')
  assert.equal(errorCode(await change({ ...create, action: 'edit', ...key() })), 'invalid_arguments')
  assert.deepEqual(await staff(), [])

  // Lose the creation response. Collect on a fresh Worker using the unchanged grant and request.
  await change(create)
  const beforeRetry = await staff()
  assert.equal(beforeRetry.length, 1)
  await restart()
  const saved = await read(change(create))
  const { segment_id } = saved
  // A new short-lived access assertion for this same consent can continue the job.
  const continued = await read(c.tool(inspect, { segment_id }, await grant(scope)))
  assert.equal(continued.revision, saved.revision)
  assert.equal(continued.member_count, 0)
  assert.equal(continued.eligible_count, 0)
  assert.equal((await staff()).length, 1)
  assert.equal((await staff())[0].id, segment_id)
  assert.equal(beforeRetry[0].id, segment_id)
  assert.equal(errorCode(await change({ ...create, definition: definition('changed') })), 'idempotency_conflict')
  const other = await grant(scope, { consent: randomUUID(), act: { sub: randomUUID(), name: 'Another agent', specialist: 'marketing' } })
  assert.equal(errorCode(await c.tool(manage, edit(saved, 'other'), other)), 'revision_conflict')
  assert.equal(errorCode(await c.tool(inspect, { segment_id }, other)), 'revision_conflict')
  const rival = await read(change({ ...create, ...key() }))
  assert.equal(errorCode(await change({ ...edit(saved, 'wrong'), segment_id: rival.segment_id })), 'revision_conflict')
  assert.equal(errorCode(await change({ ...edit(saved, 'wrong'), segment_id: 'newsletter' })), 'invalid_arguments')
  assert.equal(errorCode(await change({ action: 'edit', segment_id, definition: create.definition, ...key() })), 'invalid_arguments')

  const raced = await Promise.all([change(edit(rival, 'left')), change(edit(rival, 'right'))])
  assert.equal(raced.filter(r => r.result?.structuredContent?.active).length, 1)
  assert.equal(raced.filter(r => errorCode(r) === 'revision_conflict').length, 1)
  const count = await (await database()).prepare("SELECT count(*) n FROM lifecycle_audit_entries WHERE entity_id=? AND action='segment.edited'")
    .bind(rival.segment_id).first()
  assert.equal(count.n, 1)

  await c.adopt(heldPolicy())
  const reviewed = await change(edit(saved, 'monthly'))
  assert.equal(reviewed.decision.disposition, 'review')
  assert.deepEqual(reviewed.decision.classes.map(({ class: cls, facts }) => ({ class: cls, facts })), [standard])
  const review = reviewed.result._meta['com.runeditrun/review'].id
  assert.deepEqual((await read(preview(segment_id))).definition, definition('monthly'))
  const undo = '/agents/api/reviews/' + review + '/undo'
  assert.equal((await post(undo, {})).review.state, 'undone')
  assert.equal((await post(undo, {})).review.state, 'undone')
  const reversed = await read(preview(segment_id))
  assert.deepEqual(reversed.definition, definition('weekly'))
  assert.notEqual(reversed.revision, saved.revision)
  assert.equal(errorCode(await change(edit(saved, 'stale'))), 'revision_conflict')

  await c.adopt(approval)
  const a = await change(edit(reversed, 'early')), b = await change(edit(reversed, 'late'))
  assert.equal(a.decision.disposition, 'approval')
  assert.match((await staff()).find(row => row.id === segment_id).inclusionRuleJson, /weekly/)
  assert.equal((await c.decideApproval(a)).body.approval.state, 'executed')
  assert.equal((await c.decideApproval(b)).body.approval.state, 'refused')
  await c.adopt(autonomousPolicy())
  const approved = await read(preview(segment_id))
  assert.deepEqual(approved.definition, definition('early'))
  const audit = await c.personJson('/agents/api/audit?class=standard')
  assert.ok(audit.rows.some(row => row.resource?.kind === 'audience-segment' && row.resource.id === segment_id && row.outcome === 'done'))

  const retire = { action: 'retire', segment_id, revision: approved.revision, ...key() }
  await post('/agents/api/pause', { paused: true })
  assert.equal(errorCode(await change(retire)), 'agents_paused')
  await post('/agents/api/pause', { paused: false })
  await c.adopt(autonomousPolicy(), { paused: true })
  assert.equal(errorCode(await change(retire)), 'agents_paused')
  await c.adopt({ ...autonomousPolicy(), rules: [{ id: 'none', class: '*', do: 'blocked' },
    { id: 'first', class: 'standard', seed: 'mango', max: 1, max_per_day: 1, do: 'autonomous' }] })
  assert.equal(errorCode(await change(retire)), 'policy_blocked')
  await c.adopt(autonomousPolicy())
  const retired = await read(change(retire))
  assert.equal(retired.active, false)
  assert.deepEqual(await read(change(retire)), retired)
  assert.ok(!(await staff()).some(row => row.id === segment_id))
  assert.equal((await read(preview(segment_id))).state, 'retired')
  assert.equal(errorCode(await change(edit(retired, 'cannot edit retired'))), 'revision_conflict')
  assert.equal(errorCode(await c.tool('mango.issues.draft', { audience_id: segment_id, segment_revision: retired.revision,
    subject: 'Retired', body_html: '<p>Retired</p>', ...key() }, manager)), 'revision_conflict')
  const restore = { action: 'reverse', segment_id, revision: retired.revision, ...key() }
  const restored = await read(change(restore))
  assert.deepEqual(await read(change(restore)), restored)
  assert.equal(restored.action, 'restored')
  assert.deepEqual((await read(preview(segment_id))).definition, definition('early'))
  const changes = async () => (await (await database()).prepare("SELECT action,actor_type FROM lifecycle_audit_entries WHERE entity_type='audience-segment' AND entity_id=? ORDER BY occurred_at").bind(segment_id).all()).results
  const retained = await changes()
  assert.deepEqual(retained.map(row => row.action), ['segment.created', 'segment.edited', 'segment.edited', 'segment.edited', 'segment.retired', 'segment.restored'])
  assert.deepEqual(retained.map(row => row.actor_type), ['agent', 'agent', 'operator', 'agent', 'agent', 'agent'])

  await c.adopt(approval)
  const pending = await change(edit(restored, 'withdrawn'))
  await c.adopt(approval, { revision: c.revision, revoked: { agents: [], consents: [c.consent] } })
  assert.equal((await change(restore)).status, 401)
  const denial = await c.decideApproval(pending)
  assert.equal(denial.status, 200)
  assert.equal(denial.body.approval.state, 'refused')
  assert.equal(denial.body.approval.code, 'approval_authority_lost')
  assert.deepEqual(denial.body.approval.approvals, [])
  assert.equal((await c.decideApproval(pending)).body.approval.code, 'approval_authority_lost')
  const renewed = await grant(scope, { consent: randomUUID() })
  await post('/agents/api/agents/' + c.agentId + '/revoke', {})
  assert.equal((await c.tool(manage, edit(restored, 'retired'), renewed)).status, 401)
  const waiting = await c.tool(manage, { ...create, ...key() }, other)
  assert.equal(waiting.decision.disposition, 'approval')
  await stop()
  await restart()
  assert.equal((await c.tool(manage, { ...create, ...key() }, other)).status, 401)
  assert.equal((await c.decideApproval(waiting)).body.approval.state, 'refused')
  assert.equal((await staff()).length, 2)
  assert.deepEqual(await changes(), retained)
  await verifyHandover(t, { create, edit, definition, approval })
})
