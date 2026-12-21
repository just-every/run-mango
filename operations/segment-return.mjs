import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { accessToken, autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs'
import { queueInstallation } from './fixtures/agent-queues.mjs'

test('Mango keeps the segment, copied draft and reversal across a return to the original Worker', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST
  assert.ok(previous, 'Set MANGO_PREVIOUS_DIST to the unchanged parent dist')
  const { protocol: c, restart, returnTo } = await queueInstallation(t)
  await c.adopt(autonomousPolicy())
  const grant = { token: await accessToken(c, { scope: 'segments:read segments:write campaigns:read campaigns:write' }) }
  const manage = 'mango.segments.manage'
  const call = async (tool, args) => {
    const answer = await c.tool(tool, args, grant)
    assert.equal(errorCode(answer), null)
    return answer.result.structuredContent
  }
  const definition = value => ({ name: 'Market readers', exclusions: [], inclusion: { version: 1, operator: 'all',
    predicates: [{ sourceType: 'contact', field: 'tags', comparator: 'contains', value }] } })
  const created = await call(manage, { action: 'create', definition: definition('market'), idempotency_key: randomUUID() })
  const { segment_id, revision } = created
  const draft = await call('mango.issues.draft', { audience_id: segment_id, segment_revision: revision,
    subject: 'Winter market', body_html: '<p>Winter</p>', idempotency_key: randomUUID() })
  const edit = { action: 'edit', segment_id, revision, definition: definition('garden'), idempotency_key: randomUUID() }
  const changed = await call(manage, edit)
  const staff = async () => (await c.personJson('/api/audience/segments')).segments
  const onDesk = async () => (await c.personJson('/api/campaigns/' + draft.campaign_id + '/review')).revision
  const saved = await staff()
  assert.equal(saved.length, 1)
  assert.deepEqual(JSON.parse(saved[0].inclusionRuleJson), definition('garden').inclusion)
  await returnTo(previous)
  assert.ok(!(await c.mcp('tools/list', {}, grant)).result.tools.some(tool => tool.name === manage))
  assert.equal(errorCode(await c.tool(manage, edit, grant)), 'tool_not_found')
  assert.deepEqual(await staff(), saved)
  assert.deepEqual(JSON.parse((await onDesk()).inclusionRuleJson), definition('market').inclusion)
  assert.equal((await call('mango.issues.review', { campaign_id: draft.campaign_id })).state, 'draft')
  await restart()
  assert.deepEqual(await call(manage, edit), changed)
  const reverse = { action: 'reverse', segment_id, revision: changed.revision, idempotency_key: randomUUID() }
  const undone = await call(manage, reverse)
  assert.deepEqual(await call(manage, reverse), undone)
  assert.deepEqual(JSON.parse((await staff())[0].inclusionRuleJson), definition('market').inclusion)
  // Rehearse an interrupted review. Only the candidate knows how to undo it.
  await c.adopt(heldPolicy())
  const reviewed = await c.tool(manage, { ...edit, revision: undone.revision, idempotency_key: randomUUID() }, grant)
  assert.equal(reviewed.decision.disposition, 'review')
  const reviewId = reviewed.result._meta['com.runeditrun/review'].id
  await returnTo(previous)
  assert.deepEqual(JSON.parse((await staff())[0].inclusionRuleJson), definition('garden').inclusion)
  await restart()
  const undo = async () => {
    const response = await c.personRequest('/agents/api/reviews/' + reviewId + '/undo', { method: 'POST', body: '{}' })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).review.state, 'undone')
  }
  await undo()
  await c.adopt(autonomousPolicy())
  const inspect = () => call('mango.segments.preview', { segment_id })
  const restored = await inspect()
  assert.deepEqual(restored.definition, definition('market'))
  await restart()
  await undo()
  assert.equal((await inspect()).revision, restored.revision)
  await returnTo(previous)
  const staffEdit = await c.personRequest('/api/audience/segments/' + segment_id, {
    method: 'PUT', body: JSON.stringify({ ...saved[0], name: 'Owner changed it' }),
  })
  assert.equal(staffEdit.status, 200)
  await staffEdit.body.cancel()
  await restart()
  assert.equal(errorCode(await c.tool(manage, { ...reverse, revision: restored.revision, idempotency_key: randomUUID() }, grant)), 'revision_conflict')
  assert.equal((await staff())[0].name, 'Owner changed it')
  assert.deepEqual(JSON.parse((await onDesk()).inclusionRuleJson), definition('market').inclusion)
})
