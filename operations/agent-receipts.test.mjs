import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { accessToken, autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs'
import { APPROVAL, errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs'
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs'

const report = 'mango.newsletter.report'
const draft = 'mango.issues.draft'
const receipt = 'com.runeditrun/receipt'
const policy = { ...autonomousPolicy(), rules: [{ id: 'sign', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] }
const facts = [{ class: 'standard', facts: { measure: 1 } }]
const issue = () => ({ subject: 'Private market forecast', body_html: '<p>Weekly</p>', idempotency_key: randomUUID() })

function withheld(answer, code) {
  if (code) assert.equal(errorCode(answer), code)
  else assert.equal(answer.result?.resultType, 'input_required')
  assert.equal(answer.result?.structuredContent, undefined)
  assert.equal(answer.result?._meta?.[receipt], undefined)
  for (const item of answer.decision?.classes ?? []) assert.deepEqual(item.facts, {})
  assert.ok(!/issue_total|signup_cohorts|contacts_by_status|Private market forecast|approved_by|receipt_id|"measure"|com.runeditrun\/receipt/.test(JSON.stringify(answer.body)))
}

test('an approved report rereads current data with the original receipt only under live authority', async t => {
  const { protocol: c, database, restart, stop } = await queueInstallation(t)
  await c.adopt(policy)
  const args = { limit: 37, list: 'Private market forecast' }
  const read = async (requestState, scope = 'reports:read') =>
    c.tool(report, args, { requestState, token: await accessToken(c, { scope }) })
  const pending = await read()
  withheld(pending)
  const { requestState } = pending.result
  const id = pending.result._meta[APPROVAL].id
  assert.ok(requestState && id)
  const { approval } = await c.personJson('/agents/api/approvals/' + id)
  assert.deepEqual(approval.classes, facts)
  assert.deepEqual(approval.summary, { items: ['Read newsletter performance and signup cohorts'] })
  await restart()
  const retained = await read(requestState)
  withheld(retained)
  assert.equal(retained.result._meta[APPROVAL].id, id)
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed')
  const first = await read(requestState)
  assert.equal(first.result.structuredContent.issue_total, 0)
  const original = first.result._meta[receipt]
  assert.ok(original.id)
  assert.equal(original.approval_id, id)
  assert.equal(original.decision_id, pending.decision.id)
  assert.equal(original.decision.id, pending.decision.id)
  assert.deepEqual(original.decision.classes, first.decision.classes)
  assert.deepEqual(original.decision.classes[0].facts, facts[0].facts)
  assert.equal(original.approved_by.length, 1)

  const change = issue()
  const held = await c.tool(draft, change)
  withheld(held)
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed')
  const saved = await c.tool(draft, change)
  assert.equal(saved.result.structuredContent.saved, true)
  assert.equal(saved.result._meta[receipt].decision_id, held.decision.id)
  await restart()
  const latest = await read(requestState)
  assert.equal(latest.result.structuredContent.issue_total, 1)
  assert.deepEqual(latest.result._meta[receipt], original)
  const db = await database()
  const usage = async () => (await db.prepare('SELECT classes FROM agent_door_usage').all()).results.map(row => JSON.parse(row.classes))
  assert.deepEqual(await usage(), [facts, facts])
  withheld(await read(requestState, 'campaigns:read'), 'insufficient_scope')
  const rejected = await read()
  assert.equal((await c.decideApproval(rejected, 'reject')).body.approval.state, 'rejected')
  withheld(await read(rejected.result.requestState), 'approval_rejected')
  const events = (await db.prepare("SELECT event FROM agent_door_events WHERE json_extract(event,'$.type') LIKE 'approval.%'").all()).results
  assert.equal(events.length, 6)
  for (const { event } of events) assert.deepEqual(JSON.parse(event).classes, [{ class: 'standard' }])
  const audit = await c.personJson('/agents/api/audit')
  assert.equal(audit.differs_from_policy, 0)
  assert.deepEqual(audit.rows.find(row => row.id === pending.decision.id).classes, facts)
  assert.equal(audit.rows.filter(row => row.replay_of === pending.decision.id).length, 3)
  await c.adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] })
  withheld(await read(), 'policy_blocked')
  // The changed policy revision also invalidates the original read binding.
  withheld(await read(requestState), 'approval_authority_lost')
  withheld(await c.tool(draft, change), 'policy_blocked')
  await c.adopt(policy, { paused: true })
  withheld(await read(), 'agents_paused')
  withheld(await c.tool(draft, change), 'agents_paused')
  await c.adopt(policy)
  withheld(await read(requestState), 'approval_authority_lost')
  const open = await read()
  withheld(open)
  await stop()
  assert.equal((await read(open.result.requestState)).status, 401)
  withheld(await read(requestState), 'unauthenticated')
  assert.deepEqual(await usage(), [facts, facts])
  await checkDailyDraftReceipt(t)
})

test('retiring the original access closes a pending draft and an approved read across restart', async t => {
  const { protocol: c, restart, database } = await queueInstallation(t)
  await c.adopt(policy)
  const { grant, revoke } = await revocableAccess(c)
  const change = issue()
  const held = await c.tool(draft, change, grant)
  const read = await c.tool(report, {}, grant)
  withheld(held)
  withheld(read)
  assert.equal((await c.decideApproval(read)).body.approval.state, 'executed')
  await revoke()
  await restart()
  assert.equal((await c.tool(report, {}, grant)).status, 401)
  assert.equal((await c.decideApproval(held)).body.approval.code, 'approval_authority_lost')
  withheld(await c.tool(draft, change), 'approval_authority_lost')
  withheld(await c.tool(report, {}, { requestState: read.result.requestState }), 'approval_authority_lost')
  assert.equal(await (await database()).prepare('SELECT count(*) FROM campaigns').first('count(*)'), 0)
})

test('a stale approved discard rolls back the marker and every dependent write', async t => {
  const { protocol: c, database } = await queueInstallation(t)
  await c.adopt(autonomousPolicy())
  const { campaign_id, revision_id, saved_at } = (await c.tool(draft, issue())).result.structuredContent
  const discard = 'mango.issues.discard'
  const args = { campaign_id, revision_id, saved_at, idempotency_key: randomUUID() }
  await c.adopt(policy)
  const pending = await c.tool(discard, args)
  withheld(pending)
  const edit = { ...issue(), campaign_id, subject: 'Later issue' }
  const update = await c.tool(draft, edit)
  withheld(update)
  assert.equal((await c.decideApproval(update)).body.approval.state, 'executed')
  const saved = (await c.tool(draft, edit)).result.structuredContent
  assert.ok(saved.saved_at > saved_at)
  const denied = (await c.decideApproval(pending)).body.approval
  assert.equal(denied.state, 'refused')
  assert.equal(denied.code, 'conflict')
  withheld(await c.tool(discard, args), 'conflict')
  const db = await database()
  const state = await db.prepare(`SELECT state, json_extract(saved,'$.nativeCommitted') marker,
    json_extract(saved,'$.businessAuthority') binding FROM agent_door_approvals WHERE id=?`).bind(denied.id).first()
  assert.deepEqual(state, { state: 'refused', marker: null, binding: null })
  assert.deepEqual(await db.prepare(`SELECT state, email_subject,
    (SELECT count(*) FROM lifecycle_audit_entries WHERE action='draft.discarded') discards,
    (SELECT count(*) FROM agent_door_usage) uses FROM campaign_revisions WHERE id=?`).bind(revision_id).first(),
    { state: 'draft', email_subject: 'Later issue', discards: 0, uses: 2 })
  await c.adopt(autonomousPolicy())
  const custom = await c.tool(discard, { ...args, idempotency_key: randomUUID() })
  withheld(custom, 'draft_not_discardable')
  assert.match(custom.result.content[0].text, /Do not repeat the discard/)
})

test('native refusal after approval never returns the earlier draft or receipt', async t => {
  const { protocol: c, database } = await queueInstallation(t)
  await c.adopt(autonomousPolicy())
  const { campaign_id, revision_id, saved_at } = (await c.tool(draft, issue())).result.structuredContent
  await c.adopt(policy)
  const review = requestState => c.tool('mango.issues.review', {}, { requestState })
  const held = await review()
  withheld(held)
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed')
  const collected = await review(held.result.requestState)
  assert.equal(collected.result.structuredContent.subject, 'Private market forecast')
  assert.equal(collected.result._meta[receipt].decision_id, held.decision.id)
  const discard = await c.tool('mango.issues.discard', { campaign_id, revision_id, saved_at, idempotency_key: randomUUID() })
  assert.equal((await c.decideApproval(discard)).body.approval.state, 'executed')
  const db = await database()
  const usage = () => db.prepare('SELECT count(*) n FROM agent_door_usage').first('n')
  assert.equal(await usage(), 3)
  for (let retry = 0; retry < 2; retry++) {
    const refusal = await review(held.result.requestState)
    withheld(refusal, 'invalid_arguments')
    assert.match(refusal.result.content[0].text, /No draft is waiting/)
  }
  assert.equal(await usage(), 3)
  const audit = await c.personJson('/agents/api/audit')
  assert.deepEqual(audit.rows.slice(-2).map(row => [row.outcome, row.code, row.classes]),
    Array(2).fill(['refused', 'invalid_arguments', facts]))
})

// Collecting the original draft at its daily limit leaves one effect and one charge. Use a fresh installation.
async function checkDailyDraftReceipt(t) {
  const { protocol: c, database, restart } = await queueInstallation(t);
  await c.adopt({ ...autonomousPolicy(), rules: [
    { id: 'default', class: '*', do: 'blocked' },
    { ...heldPolicy().rules[0], seed: 'mango', max_per_day: 1 },
  ] });
  const args = issue();
  const pending = await c.tool(draft, args);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const first = await c.tool(draft, args);
  assert.equal(first.result.structuredContent.saved, true);
  await restart();
  assert.equal(errorCode(await c.tool(draft, issue())), 'policy_blocked');
  const collected = await c.tool(draft, args);
  assert.deepEqual(collected.result.structuredContent, first.result.structuredContent);
  assert.ok(first.result._meta[receipt]?.id);
  assert.deepEqual(collected.result._meta[receipt], first.result._meta[receipt]);
  assert.deepEqual(await (await database()).prepare(`SELECT count(*) drafts,
    (SELECT count(*) FROM agent_door_usage) charges FROM campaigns`).first(), { drafts: 1, charges: 1 });
}
