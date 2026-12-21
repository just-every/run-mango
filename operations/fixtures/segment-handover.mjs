import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { accessToken, autonomousPolicy, heldPolicy } from '../../src/vendor/base/agent-door/conformance/crypto.mjs'
import { errorCode } from '../../src/vendor/base/agent-door/conformance/protocol.mjs'
import { queueInstallation } from './agent-queues.mjs'

const preview = 'mango.segments.preview', manage = 'mango.segments.manage', draft = 'mango.issues.draft'
const scope = 'segments:read segments:write campaigns:write campaigns:read'
const key = () => ({ idempotency_key: randomUUID() })
async function read(answer) {
  const response = await answer
  assert.equal(errorCode(response), null)
  assert.ok(response.result?.structuredContent)
  assert.doesNotMatch(JSON.stringify(response.result), /contact_id|destination|@|members":/)
  return response.result.structuredContent
}
async function denied(answer, code = 'revision_conflict') {
  const response = await answer
  assert.equal(errorCode(response), code)
  assert.equal(response.result?.structuredContent, undefined)
  assert.equal(response.result?._meta?.['com.runeditrun/receipt'], undefined)
  assert.doesNotMatch(JSON.stringify(response.body), /Market readers|delegated-edit|member_count|eligible_count|Private issue/)
}

export async function verifyHandover(t, { create, edit, definition, approval }) {
  const previous = process.env.MANGO_HANDOVER_PREVIOUS_DIST
  const { protocol: c, restart, returnTo, stop } = await queueInstallation(t)
  if (previous) await returnTo(previous)
  await c.adopt(autonomousPolicy())
  const creator = { token: await accessToken(c, { scope }) }
  const createSegment = () => read(c.tool(manage, { ...create, ...key() }, creator))
  const original = await createSegment(), rival = await createSegment()
  const { segment_id, revision } = original
  if (previous) await restart()
  const act = { sub: randomUUID(), name: 'Weekend editor', specialist: 'marketing' }
  const consent = randomUUID()
  const access = async (extra = {}) => ({ token: await accessToken(c, { act, consent, scope, ...extra }) })
  const delegate = await access()
  const call = (tool, args, grant = delegate) => c.tool(tool, args, grant)
  const path = '/api/settings/segment-handover/' + segment_id
  const status = () => c.personJson(path)
  const choose = async (request, expected = 200) => {
    const response = await c.personRequest(path, { method: 'PUT', body: JSON.stringify(request) })
    assert.equal(response.status, expected)
    return response.json()
  }
  const content = { subject: 'Private issue', body_html: '<p>Seasonal produce</p>', audience_id: segment_id }
  const legacy = { ...content, segment_revision: revision, ...key() }
  const changedIdentity = await access({ consent: c.consent })
  await denied(call(preview, { segment_id }, changedIdentity))
  await denied(call(manage, edit(original, 'same-consent'), changedIdentity))
  await denied(call(draft, { ...legacy, ...key() }, changedIdentity))
  await denied(call(manage, edit(original, 'denied')))
  await denied(call(draft, legacy))
  await denied(call(draft, { ...content, ...key() }), 'invalid_arguments')
  const proposal = await call(preview, { definition: create.definition })
  await read(proposal)
  const decisionId = proposal.decision.id
  const before = await status()
  assert.equal(before.creator, c.agentId)
  assert.equal(before.active, false)
  assert.ok(before.proposals.some(row => row.agent === act.sub && row.decisionId === decisionId && row.edit && row.draft))
  const enable = { list: 'newsletter', revision, expectedId: before.expectedId, decisionId }
  assert.equal((await c.request(path)).status, 401)
  await choose({ ...enable, list: 'other' }, 400)
  await choose({ ...enable, revision: rival.revision }, 409)
  await choose({ ...enable, decisionId: randomUUID() }, 409)
  await choose(enable)
  await restart()
  const setting = await status()
  assert.equal(setting.active, true)
  assert.equal(setting.history.length, 1)
  assert.equal(setting.history[0].agent, act.sub)
  await choose(enable, 409)
  const handover_id = setting.expectedId
  const selection = { segment_id, handover_id }
  const inspect = () => read(call(preview, selection))
  assert.deepEqual((await inspect()).definition, create.definition)
  await denied(call(preview, { segment_id }))
  await denied(call(preview, { ...selection, segment_id: rival.segment_id }))
  await denied(call(preview, selection, await access({ consent: randomUUID() })))
  await denied(call(preview, selection, await access({ client_id: randomUUID() })))
  await denied(call(preview, selection, await access({ act: { ...act, sub: randomUUID() } })))
  const editArgs = { ...edit(original, 'delegated-edit'), handover_id }
  await denied(call(manage, editArgs, await access({ scope: 'segments:write' })))
  assert.equal((await call(manage, editArgs, await access({ scope: 'segments:read' }))).status, 403)
  await denied(call(manage, { ...selection, action: 'retire', revision, ...key() }))
  await denied(call(manage, { ...selection, action: 'reverse', revision, ...key() }))
  const foreign = (await queueInstallation(t)).protocol
  await foreign.adopt(autonomousPolicy())
  assert.equal((await foreign.tool(preview, selection, delegate)).status, 401)
  await denied(foreign.tool(preview, selection, { token: await accessToken(foreign, { act, scope, consent }) }))
  await denied(call(preview, selection, await access({ business: randomUUID() })), 'unauthenticated')

  // Lose both mutation responses. Recover with the original arguments and a
  // fresh short-lived assertion for this same grant.
  await call(manage, editArgs)
  await restart()
  const edited = await read(call(manage, editArgs, await access()))
  assert.equal((await inspect()).revision, edited.revision)
  assert.deepEqual((await inspect()).definition, definition('delegated-edit'))
  await denied(call(manage, { ...editArgs, ...key() }))
  await denied(call(draft, { ...legacy, handover_id, ...key() }))
  await denied(call(draft, { ...content, handover_id, ...key() }), 'invalid_arguments')
  await denied(call(draft, { ...legacy, handover_id, audience_id: rival.segment_id, segment_revision: rival.revision, ...key() }))
  const copy = { ...content, handover_id, segment_revision: edited.revision, ...key() }
  await denied(call(draft, copy, await access({ scope: 'campaigns:write' })))
  await call(draft, copy)
  await restart()
  const result = await read(call(draft, copy, await access()))
  assert.equal(result.state, 'draft')
  assert.equal(result.audience.id, segment_id)
  assert.equal(result.scheduled_at, null)
  assert.equal(result.authority.scope_present, false)
  assert.equal((await call('mango.issues.schedule', {}, delegate)).status, 403)
  const native = () => c.personJson('/api/campaigns/' + result.campaign_id + '/review')
  const saved = await native()
  assert.equal(saved.draftReceipts.length, 1)
  assert.equal(saved.draftReceipts[0].id, result.receipt_id)
  assert.deepEqual(JSON.parse(saved.revision.inclusionRuleJson), definition('delegated-edit').inclusion)
  assert.equal(saved.revision.messageCategory, 'newsletter')
  assert.equal((await status()).creator, c.agentId)
  if (previous) {
    const onlyRead = '/api/audience/segments'
    const retained = await c.personJson(onlyRead)
    await returnTo(previous, { onlyRead })
    assert.equal((await call(preview, selection)).status, 503)
    assert.deepEqual(await c.personJson(onlyRead), retained)
    await restart()
    assert.deepEqual(await read(call(draft, copy)), result)
  }
  const undo = { ...selection, revision: edited.revision, action: 'reverse', ...key() }
  const reversed = await read(call(manage, undo))
  assert.deepEqual(await read(call(manage, undo)), reversed)
  assert.deepEqual((await inspect()).definition, create.definition)
  assert.deepEqual((await native()).revision, saved.revision)
  assert.deepEqual((await read(c.tool(preview, { segment_id }, creator))).definition, create.definition)
  const audit = (await c.personJson('/agents/api/audit?class=standard')).rows
  for (const tool of [manage, draft]) assert.ok(audit.some(row => row.agent.id === act.sub && row.tool === tool &&
    row.resource?.id === segment_id && row.outcome === 'done'))

  const post = async (path, body) => {
    const response = await c.personRequest(path, { method: 'POST', body: JSON.stringify(body) })
    assert.equal(response.status, 200)
    return response.json()
  }
  await post('/agents/api/pause', { paused: true })
  await denied(call(preview, selection), 'agents_paused')
  assert.equal((await status()).active, false)
  await post('/agents/api/pause', { paused: false })
  await c.adopt(approval)
  const approvedCopy = { ...copy, segment_revision: reversed.revision, ...key() }
  const approved = await call(draft, approvedCopy)
  assert.equal(approved.decision.disposition, 'approval')
  assert.equal((await c.decideApproval(approved)).body.approval.state, 'executed')
  const approvedDraft = await read(call(draft, approvedCopy))
  assert.equal(approvedDraft.state, 'draft')
  assert.deepEqual(await read(call(draft, approvedCopy)), approvedDraft)
  const pending = await call(manage, { ...edit(reversed, 'held'), handover_id })
  const waiting = await call(draft, { ...copy, segment_revision: reversed.revision, ...key() })
  assert.equal(pending.decision.disposition, 'approval')
  assert.equal(waiting.decision.disposition, 'approval')
  const withdrawn = await choose({ ...enable, expectedId: handover_id, revision: reversed.revision, decisionId: null })
  assert.equal(withdrawn.active, false)
  assert.equal(withdrawn.history[0].action, 'segment.withdrawn')
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'refused')
  assert.equal((await c.decideApproval(waiting)).body.approval.state, 'refused')
  await c.adopt(autonomousPolicy())
  await restart()
  await denied(call(preview, selection))
  await denied(call(manage, editArgs))
  await denied(call(draft, copy))
  await denied(call(draft, approvedCopy))
  await denied(call(draft, { ...copy, segment_revision: reversed.revision, ...key() }))
  await denied(call(draft, { ...content, ...key() }), 'invalid_arguments')
  await denied(call('mango.audiences.list', { audience_id: segment_id }), 'invalid_arguments')
  assert.ok(!(await read(call('mango.audiences.list', {}))).audiences.some(row => row.id === segment_id))
  assert.deepEqual((await native()).revision, saved.revision)
  assert.equal((await read(c.tool(preview, { segment_id }, creator))).revision, reversed.revision)
  const independent = await read(call('mango.issues.review', { campaign_id: approvedDraft.campaign_id }))
  assert.equal(independent.audience.name, null)
  assert.equal(independent.audience.rules_changed, undefined)

  const replace = async (decisionId, revision) => {
    const { expectedId } = await status()
    const current = await choose({ ...enable, expectedId, decisionId, revision })
    assert.equal(current.active, true)
    return { segment_id, handover_id: current.expectedId }
  }
  const narrow = await call(preview, { definition: create.definition }, await access({ scope: 'segments:read' }))
  const view = await replace(narrow.decision.id, reversed.revision)
  assert.equal((await read(call(preview, view))).revision, reversed.revision)
  await denied(call(manage, { ...edit(reversed, 'wider'), ...view }))
  await denied(call(draft, { ...copy, handover_id: view.handover_id, segment_revision: reversed.revision, ...key() }))
  const renewed = await replace(decisionId, reversed.revision)
  await denied(call(preview, view))
  await denied(call(manage, editArgs))
  await denied(call(draft, copy))
  await c.adopt(heldPolicy())
  const reviewed = await call(manage, { ...edit(reversed, 'reviewed'), ...renewed })
  assert.equal(reviewed.decision.disposition, 'review')
  const reviewId = reviewed.result._meta['com.runeditrun/review'].id
  assert.equal((await post('/agents/api/reviews/' + reviewId + '/undo', {})).review.state, 'undone')
  await c.adopt(autonomousPolicy())
  await denied(call(preview, renewed))
  const current = await read(c.tool(preview, { segment_id }, creator))
  assert.deepEqual(current.definition, create.definition)
  const ending = await replace(decisionId, current.revision)
  const retire = async (action, revision) => read(c.tool(manage, { segment_id, revision, action, ...key() }, creator))
  const retired = await retire('retire', current.revision)
  await denied(call(preview, ending))
  const restored = await retire('reverse', retired.revision)
  await denied(call(preview, ending))
  const final = await replace(decisionId, restored.revision)
  await c.adopt(autonomousPolicy(), { revision: c.revision, revoked: { agents: [], consents: [consent] } })
  assert.equal((await call(preview, final)).status, 401)
  await denied(call(preview, final, await access({ consent: randomUUID() })))
  assert.equal((await status()).active, false)
  await stop()
  await restart()
  assert.equal((await call(preview, final, await access({ consent: randomUUID() }))).status, 401)
  assert.deepEqual((await native()).revision, saved.revision)
}
