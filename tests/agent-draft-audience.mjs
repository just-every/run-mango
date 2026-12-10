import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const inclusionRuleJson = JSON.stringify({ version: 1, operator: 'all', predicates: [
  { sourceType: 'contact', field: 'emailStatus', comparator: 'eq', value: 'unsubscribed' },
] })
const segmentBody = { name: 'Empty saved segment', inclusionRuleJson, exclusionRulesJson: '[]' }
const issueBody = { subject: 'An unsent issue', body_html: '<p>Notes for the next issue.</p>' }

export default async function verifyDraftAudience({ request, origin, cookie, tool }) {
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
  assert.equal(draft.state, 'draft')
  assert.match(draft.waiting_for, /Decision Desk/)
  assert.equal(draft.postal_address_present, false)
  assert.equal(draft.ready_to_approve, false)
  assert.deepEqual(draft.audience, { ...newsletter, ...zero })
  assert.deepEqual(await call('mango.issues.draft', draftArgs), draft)

  const campaign = { campaign_id: draft.campaign_id }
  const reviewPath = `/api/campaigns/${draft.campaign_id}/review`
  const original = await native(reviewPath, 200)
  const updated = await call('mango.issues.draft', { ...campaign, audience_id: saved.id, idempotency_key: randomUUID() })
  assert.equal(updated.revision_id, draft.revision_id)
  assert.equal(updated.subject, draft.subject)
  assert.deepEqual(updated.audience, { ...saved, ...zero })
  const targeted = await native(reviewPath, 200)
  assert.equal(targeted.revision.emailBody, original.revision.emailBody)
  assert.deepEqual(targeted.steps, original.steps)

  // A saved segment supplies rules by value. Deleting it cannot retarget this draft.
  await native(`/api/audience/segments/${saved.id}`, 200, { method: 'DELETE' })
  const editedIssue = { ...issueBody, subject: 'An edited unsent issue' }
  await call('mango.issues.draft', { ...editedIssue, ...campaign, idempotency_key: randomUUID() })
  const review = await call('mango.issues.review', campaign)
  assert.equal(review.campaign_id, draft.campaign_id)
  assert.equal(review.revision_id, draft.revision_id)
  assert.equal(review.subject, editedIssue.subject)
  assert.equal(review.state, 'draft')
  assert.equal(review.postal_address_present, false)
  assert.equal(review.ready_to_approve, false)
  assert.deepEqual(review.audience, { ...saved, name: null, ...zero })

  const details = await native(reviewPath, 200)
  assert.deepEqual(JSON.parse(details.revision.inclusionRuleJson), JSON.parse(inclusionRuleJson))
  assert.equal(details.revision.physicalAddress, '')
  assert.deepEqual(details.steps, [])
  assert.ok(details.attribution.preparedBy.agentName)
  assert.equal(details.attribution.revisionApprover, null)
  const finalReport = await call('mango.newsletter.report', {})
  assert.deepEqual(finalReport.list.contacts_by_status, {})
  const issue = finalReport.issues.find(item => item.campaign_id === draft.campaign_id)
  assert.equal(issue.state, 'draft')
  assert.equal(issue.next_send_at, null)
  assert.equal(issue.results, undefined)
  console.log('Mango draft audience: zero candidates, exclusions and eligible email contacts; saved segment rules persisted; no address, approval or send step.')
}
