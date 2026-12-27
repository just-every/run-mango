import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import verifySignupAudience from './agent-signup-audience.mjs'
import verifyConfirmedOptIns from './agent-confirmed-opt-ins.mjs'
import eraseStoppedStrangers from './agent-stopped-strangers.mjs'

const inclusionRuleJson = JSON.stringify({ version: 1, operator: 'all', predicates: [
  { sourceType: 'contact', field: 'emailStatus', comparator: 'eq', value: 'unsubscribed' },
] })
const segmentBody = { name: 'Empty saved segment', inclusionRuleJson, exclusionRulesJson: '[]' }
const issueBody = { subject: 'An unsent issue', body_html: '<p>Notes for the next issue.</p>' }

export default async function verifyDraftAudience({ request, origin, cookie, tool, database, mail, email }) {
  async function native(path, status, options = {}) {
    const response = await request(origin + path, { ...options, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' } })
    assert.equal(response.status, status)
    return response.json()
  }
  async function call(name, args) {
    const answer = await tool(name, args)
    assert.equal(answer.status, 200)
    assert.equal(Boolean(answer.result.isError), false)
    return answer.result.structuredContent
  }

  await eraseStoppedStrangers({ request, origin, cookie, database })
  // The hosted verifier may supply a postal address. Exercise the saved incomplete profile explicitly.
  await native('/api/settings/sender', 200, { method: 'PUT', body: JSON.stringify({
    displayName: 'Synthetic sender', fromEmail: 'news@example.test', replyToEmail: 'reply@example.test', physicalAddress: '',
  }) })
  const report = await call('mango.newsletter.report', {})
  assert.deepEqual(report.list.contacts_by_status, {})
  const { segment } = await native('/api/audience/segments', 201, { method: 'POST', body: JSON.stringify(segmentBody) })
  const { audiences } = await call('mango.audiences.list', {})
  const newsletter = audiences.find(audience => audience.kind === 'newsletter')
  const saved = { id: segment.id, name: segment.name, kind: 'saved_segment' }
  assert.ok(newsletter?.id)
  assert.deepEqual(audiences.find(audience => audience.id === segment.id), saved)

  const refused = await tool('mango.issues.draft', { ...issueBody, audience_id: 'missing-audience', idempotency_key: randomUUID() })
  const error = refused.result?._meta?.['com.runeditrun/error']
  assert.equal(error?.code, 'invalid_arguments')
  assert.equal(error?.field, 'audience_id')
  assert.deepEqual((await call('mango.newsletter.report', {})).issues, report.issues)

  // No audience_id: the draft starts on the newsletter list and reads back as it.
  const draftArgs = { ...issueBody, idempotency_key: randomUUID() }
  const draft = await call('mango.issues.draft', draftArgs)
  const zero = { status: 'ok', candidate_count: 0, excluded_count: 0, eligible_count: 0 }
  assert.equal(draft.saved, true)
  assert.equal(draft.tracking_enabled, false)
  assert.equal(draft.state, 'draft')
  assert.match(draft.waiting_for, /Decision Desk/)
  assert.equal(draft.postal_address_present, false)
  assert.equal(draft.ready_to_approve, false)
  assert.deepEqual(draft.audience, { ...newsletter, selection_recorded: false, ...zero })
  assert.deepEqual(await call('mango.issues.draft', draftArgs), draft)

  const campaign = { campaign_id: draft.campaign_id }
  const reviewPath = `/api/campaigns/${draft.campaign_id}/review`
  const original = await native(reviewPath, 200)
  // The same empty newsletter audience can be implicit or explicitly selected.
  const before = await call('mango.issues.review', campaign)
  assert.deepEqual(before.audience, draft.audience)
  assert.deepEqual(before.draft_receipts, [{ id: draft.receipt_id, saved_at: draft.saved_at, status: 'unchanged' }])
  const selected = await call('mango.issues.draft', { ...campaign, audience_id: newsletter.id, idempotency_key: randomUUID() })
  const confirmed = await call('mango.issues.review', campaign)
  assert.deepEqual(selected.audience, { ...newsletter, selection_recorded: true, ...zero })
  assert.deepEqual(confirmed.audience, selected.audience)
  assert.deepEqual(confirmed.draft_receipts.map(r => r.status), ['unchanged', 'superseded'])
  assert.equal(confirmed.revision_id, draft.revision_id)
  assert.equal(confirmed.subject, issueBody.subject)
  assert.equal(confirmed.state, 'draft')
  assert.equal(confirmed.postal_address_present, false)
  assert.equal(confirmed.ready_to_approve, false)
  const newsletterDraft = await native(reviewPath, 200)
  assert.equal(newsletterDraft.revision.emailBody, original.revision.emailBody)
  assert.equal(newsletterDraft.revision.physicalAddress, '')
  assert.equal(newsletterDraft.attribution.revisionApprover, null)
  assert.deepEqual(newsletterDraft.steps, [])

  const updated = await call('mango.issues.draft', { ...campaign, audience_id: saved.id, idempotency_key: randomUUID() })
  assert.equal(updated.revision_id, draft.revision_id)
  assert.equal(updated.subject, draft.subject)
  assert.deepEqual(updated.audience, { ...saved, selection_recorded: true, ...zero })
  const targeted = await native(reviewPath, 200)
  assert.equal(targeted.revision.emailBody, original.revision.emailBody)
  assert.deepEqual(targeted.steps, original.steps)
  assert.deepEqual(targeted.draftReceipts.map(r => r.status), ['unchanged', 'superseded', 'superseded'])

  // A saved segment supplies rules by value. Deleting it cannot retarget this draft.
  await native(`/api/audience/segments/${saved.id}`, 200, { method: 'DELETE' })
  const editedIssue = { ...issueBody, tracking_enabled: true, subject: 'An edited unsent issue' }
  await call('mango.issues.draft', { ...editedIssue, ...campaign, idempotency_key: randomUUID() })
  const review = await call('mango.issues.review', campaign)
  assert.equal(review.campaign_id, draft.campaign_id)
  assert.equal(review.revision_id, draft.revision_id)
  assert.equal(review.subject, editedIssue.subject)
  assert.equal(review.tracking_enabled, true)
  assert.equal(review.state, 'draft')
  assert.equal(review.postal_address_present, false)
  assert.equal(review.ready_to_approve, false)
  assert.deepEqual(review.audience, { ...saved, name: null, selection_recorded: true, ...zero })

  const details = await native(reviewPath, 200)
  assert.deepEqual(JSON.parse(details.revision.inclusionRuleJson), JSON.parse(inclusionRuleJson))
  assert.equal(details.revision.physicalAddress, '')
  assert.deepEqual(details.steps, [])
  assert.ok(details.attribution.preparedBy.agentName)
  assert.equal(details.attribution.revisionApprover, null)
  const missing = await tool('mango.newsletter.report', { campaign_id: 'missing' })
  assert.equal(missing.result?._meta?.['com.runeditrun/error']?.field, 'campaign_id')
  const finalReport = await call('mango.newsletter.report', campaign)
  assert.deepEqual(finalReport.list.contacts_by_status, {})
  const issue = finalReport.issues.find(item => item.campaign_id === draft.campaign_id)
  assert.equal(issue.state, 'draft')
  assert.equal(issue.next_send_at, null)
  assert.equal(issue.results, undefined)

  const discardArgs = { ...campaign, revision_id: review.revision_id, saved_at: review.saved_at, idempotency_key: randomUUID() }
  const stale = await tool('mango.issues.discard', { ...discardArgs, saved_at: draft.saved_at, idempotency_key: randomUUID() })
  assert.equal(stale.result?._meta?.['com.runeditrun/error']?.code, 'draft_not_discardable')
  const guidance = JSON.parse(stale.result.content[0].text)
  assert.match(guidance.next, /mango\.issues\.review/)
  assert.doesNotMatch(guidance.next, /resend|mango\.issues\.cancel/i)
  assert.equal((await native(reviewPath, 200)).revision.state, 'draft')
  const discarded = await call('mango.issues.discard', discardArgs)
  assert.deepEqual(discarded, { ...campaign, state: 'cancelled', discarded: true })
  assert.deepEqual(await call('mango.issues.discard', discardArgs), discarded)
  const history = await native(reviewPath, 200)
  assert.equal(history.campaign.state, 'cancelled')
  assert.equal(history.revision.state, 'discarded')
  assert.equal(history.revision.emailBody, details.revision.emailBody)
  assert.equal((await native('/api/campaigns?state=draft', 200)).campaigns.some(row => row.id === draft.campaign_id), false)
  const receipt = (await call('mango.newsletter.report', {})).issues.find(item => item.campaign_id === draft.campaign_id)
  assert.equal(receipt.state, 'cancelled')
  assert.equal(receipt.next_send_at, null)
  assert.equal(receipt.results, undefined)

  const copyTool = 'mango.campaigns.read'
  const closed = await tool(copyTool, campaign)
  assert.equal(closed.result?._meta?.['com.runeditrun/error']?.code, 'invalid_arguments')
  const db = await database('DB')
  async function checkCopy({ campaign_id, revision_id, saved_at }) {
    const stored = await db.prepare(`SELECT email_subject AS subject, preheader, email_text AS body_text
      FROM campaign_revisions WHERE campaign_id=? AND id=?`).bind(campaign_id, revision_id).first()
    assert.ok(stored)
    const copy = await call(copyTool, { campaign_id })
    // Compare the entire answer without printing the draft on failure.
    assert.ok(isDeepStrictEqual(copy, { campaign_id, revision_id, saved_at, ...stored }), 'Expected only the text of this save')
  }

  // Same subject and revision throughout. A retry cannot reinstate an older proposal.
  const first = await call('mango.issues.draft', { ...issueBody, idempotency_key: randomUUID() })
  const target = { campaign_id: first.campaign_id }
  await checkCopy(first)
  const changed = { ...target, ...issueBody, preheader: 'Revised workshop notes', body_html: '<p>Private synthetic copy', idempotency_key: randomUUID() }
  const second = await call('mango.issues.draft', changed)
  assert.equal(second.revision_id, first.revision_id)
  assert.ok(second.saved_at > first.saved_at)

  // Another issue has the same subject and retains plain wording different from its HTML.
  const other = await call('mango.issues.draft', { ...issueBody, preheader: 'Paper boats', idempotency_key: randomUUID() })
  assert.notEqual(other.campaign_id, first.campaign_id)
  const setPlain = text => db.prepare('UPDATE campaign_revisions SET email_text=? WHERE id=?').bind(text, other.revision_id).run()
  await setPlain('Fold once.\n\nThen  open the sheet.\n')
  await checkCopy(second)
  await checkCopy(other)
  await setPlain('')
  const empty = await tool(copyTool, { campaign_id: other.campaign_id })
  assert.equal(empty.result?._meta?.['com.runeditrun/error']?.code, 'invalid_arguments')

  const read = async () => (await call('mango.issues.review', target)).draft_receipts
  assert.deepEqual((await read()).map(r => r.status), ['unchanged', 'superseded'])
  const timed = await call('mango.issues.draft', { ...changed, send_at: '2035-06-12T09:00', idempotency_key: randomUUID() })
  assert.equal(timed.revision_id, first.revision_id)
  assert.deepEqual(await call('mango.issues.draft', changed), second)
  const evidence = await db.prepare('SELECT detail_json FROM lifecycle_audit_entries WHERE id=?').bind(second.receipt_id).first()
  assert.doesNotMatch(evidence.detail_json, /Private synthetic|emailStatus|<p>/)
  await db.prepare(`INSERT INTO lifecycle_audit_entries
    SELECT 'old-save','old-operation',entity_type,entity_id,action,actor_type,actor_id,
      json_remove(detail_json,'$.proposal'),occurred_at-1,created_at-1 FROM lifecycle_audit_entries WHERE id=?`).bind(first.receipt_id).run()
  const failed = await tool('mango.issues.draft', { ...changed, body_html: 'x'.repeat(105000), idempotency_key: randomUUID() })
  assert.equal(failed.result?._meta?.['com.runeditrun/error']?.field, 'body_html')
  const comparison = await read()
  assert.deepEqual(comparison.map(r => r.id), [timed.receipt_id, second.receipt_id, first.receipt_id, 'old-save'])
  assert.deepEqual(comparison.map(r => r.status), ['unchanged', 'superseded', 'superseded', 'unknown'])
  assert.deepEqual((await native('/api/campaigns/' + first.campaign_id + '/review', 200)).draftReceipts, comparison)
  await native('/api/campaign-revisions/' + first.revision_id, 200, { method: 'PATCH', body: JSON.stringify({ preheader: 'Owner edit' }) })
  assert.deepEqual((await read()).map(r => r.status), ['superseded', 'superseded', 'superseded', 'unknown'])
  assert.deepEqual(await db.prepare('SELECT detail_json FROM lifecycle_audit_entries WHERE id=?').bind(second.receipt_id).first(), evidence)
  console.log('Mango owner and agent read 1 unchanged, 2 superseded and 1 unknown save. Owner edit left 3 superseded and 1 unknown.')
  // Concurrent writers may serialize or lose the draft guard. Only committed saves get receipts.
  const [agent, owner] = await Promise.all([
    tool('mango.issues.draft', { ...changed, body_html: '<p>Concurrent edit</p>', idempotency_key: randomUUID() }),
    request(origin + '/api/campaign-revisions/' + first.revision_id, { method: 'PATCH',
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ preheader: 'Concurrent owner' }) }),
  ])
  assert.ok([200, 409].includes(owner.status))
  await owner.body?.cancel()
  const after = await call('mango.issues.review', target)
  const raced = agent.result.structuredContent
  if (raced?.saved) {
    const [latest] = after.draft_receipts
    assert.equal(after.draft_receipts.length, 5)
    assert.equal(latest.id, raced.receipt_id)
    assert.equal(latest.status, latest.saved_at === after.saved_at ? 'unchanged' : 'superseded')
  } else {
    assert.equal(owner.status, 200)
    assert.equal(agent.result._meta['com.runeditrun/error'].field, 'campaign_id')
    assert.equal(after.draft_receipts.length, 4)
  }
  await verifyConfirmedOptIns({ tool, database })
  await verifySignupAudience({ request, origin, cookie, tool, database, mail, email })
  console.log('Mango distinguished a saved newsletter choice from the default with zero eligible recipients and no postal address. A stale discard was refused and discarded content stayed in history.')
}
