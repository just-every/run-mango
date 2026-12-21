import { test, expect } from '@playwright/test'
import { commit, error, fresh, newsletter, sendTime } from './agent-newsletter'
import { delegate, delegated, enable, plan, scope } from './delegation'

const draft = 'mango.issues.draft', review = 'mango.issues.review'
const write = 'campaigns:write', read = 'campaigns:read'
const content = { subject: 'Market news', body_html: '<p>Visit the <a href="https://shop.example.test/market">market</a>.</p>' }
const tomorrow = () => sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00'
const testPlan = { ...plan, defaultVariant: 1, minimumClickPercent: 2.5, durationMinutes: 60 }

test('[EXP-001][CAMP-004][SURFACE-002] propose and revise a test under draft rights and compare the native checks', async () => {
  await newsletter(Array.from({ length: 7 }, (_, i) => 'reader' + i + '@example.test'), async site => {
    const small = { ...testPlan, audiencePercent: 10 }
    const first = await site.draft({ ...content, tracking_enabled: true, send_at: tomorrow(), subject_test: small })
    const { campaign_id, revision_id } = first
    expect(first.subject_test).toMatchObject({ ...small, sample: 0, remainder: 7, minimum_eligible: 20, audience_sufficient: false })
    const path = '/api/campaigns/' + campaign_id
    const compare = async (saved, subjectTest, blocking) => {
      const checked = await site.review(campaign_id)
      const native = await site.api(path + '/checks', 'POST', { revisionId: revision_id })
      const owner = await site.api(path + '/review')
      expect(owner.revision.subjectTest).toEqual(subjectTest)
      expect(owner.revision.id).toBe(revision_id)
      expect(Date.parse(owner.revision.updatedAt)).toBe(saved.saved_at)
      expect(owner.draftReceipts).toEqual(checked.draft_receipts)
      expect(native.eligibleCount).toBe(7)
      const kind = 'experiment.subject-lines'
      const finding = native.checks.find(check => check.kind === kind)
      expect(finding.blocking).toBe(blocking)
      expect(owner.checks).toContainEqual(expect.objectContaining({ kind, blocking, detail: finding.detail }))
      expect(checked).toMatchObject({ revision_id, saved_at: saved.saved_at, state: 'draft',
        review_digest: saved.review_digest, subject_test: saved.subject_test, tracking_enabled: true,
        eligible_recipients: native.eligibleCount, ready_to_approve: !blocking, ready_to_schedule: false,
        authority: { tool: delegate, required_scope: scope, scope_present: false, can_request_now: false, reserved: false } })
      expect(checked.blockers.filter(row => row.check === kind).map(row => row.says))
        .toEqual(blocking ? [expect.stringContaining(finding.detail)] : [])
      return checked
    }
    const before = await compare(first, small, true)
    expect(before.blockers).toContainEqual(expect.objectContaining({ check: 'delegation_disabled' }))
    const change = { campaign_id, subject_test: testPlan, ...fresh() }
    const edit = () => site.tool(draft, change, write)
    const saved = await edit()
    expect(saved.subject_test).toMatchObject({ ...testPlan, sample: 3, remainder: 4, minimum_eligible: 4, audience_sufficient: true,
      default_subject: testPlan.subjects[1], cutoff_if_approved_now: new Date(Date.parse(saved.scheduled_at) + 3600000).toISOString() })
    const current = await compare(saved, testPlan, false)
    expect(current.review_digest).not.toBe(before.review_digest)
    expect(current.draft_receipts.map(row => row.status)).toEqual(['unchanged', 'superseded'])
    expect(await site.status(review, { campaign_id }, write)).toBe(403)
    expect(await site.status('mango.issues.schedule', commit(current), write)).toBe(403)
    expect(await site.status(draft, change, read)).toBe(403)
    expect(await site.status(delegate, delegated(current), write)).toBe(403)
    expect(error(await site.send(commit(current)))).toBe('invalid_arguments')

    await enable(site, false)
    await site.policy([{ id: 'default', class: '*', do: 'blocked' },
      ...['standard', 'commitment', 'live'].map(name => ({ id: name, class: name, do: 'autonomous' })),
      { id: 'sample', class: 'external', max: 3, do: 'autonomous' }])
    const limited = await site.review(campaign_id)
    expect(limited.authority.disposition).toBe('blocked')
    const denied = await site.call(delegate, delegated(limited), scope)
    expect(error(denied)).toBe('policy_blocked')
    expect(denied.decision.classes.find(row => row.class === 'external').facts).toEqual({})
    expect(denied.result._meta['com.runeditrun/receipt']).toBeUndefined()
    const audit = await site.person('/agents/api/audit')
    const blocked = audit.rows.find(row => row.id === denied.decision.id)
    expect(blocked.classes.find(row => row.class === 'external').facts.measure).toBe(7)
    expect(audit.differs_from_policy).toBe(0)
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }])
    const ready = await site.review(campaign_id)
    expect(ready.ready_to_schedule).toBe(true)
    const remove = { campaign_id, subject_test: null, ...fresh() }
    await site.call(draft, remove, write) // reply lost
    await site.reopen()
    const removed = await site.review(campaign_id)
    expect(removed).toMatchObject({ subject_test: null, subject: content.subject, tracking_enabled: true,
      authority: { required_scope: 'campaigns:send' } })
    expect(removed.review_digest).not.toBe(ready.review_digest)
    expect(error(await site.call(delegate, delegated(ready), scope))).toBe('approval_evidence_changed')
    expect((await site.tool(draft, remove, write)).receipt_id).toBe(removed.draft_receipts[0].id)
    expect(await edit()).toEqual(saved)
    expect(error(await site.call(draft, { ...change, subject_test: small }, write))).toBe('idempotency_conflict')
    expect((await site.review(campaign_id)).draft_receipts).toEqual(removed.draft_receipts)
    expect(removed.draft_receipts.map(row => row.status)).toEqual(['unchanged', 'superseded', 'superseded'])
    expect((await site.api(path + '/review')).revision.subjectTest).toBeNull()
    expect((await site.report(campaign_id)).results).toBeUndefined()
    const db = await site.database('DB')
    expect(await db.prepare(`SELECT (SELECT count(*) FROM campaign_approval_requests) approvals,
      (SELECT count(*) FROM recipient_steps) recipients, (SELECT count(*) FROM step_dispatches) dispatches`).first())
      .toEqual({ approvals: 0, recipients: 0, dispatches: 0 })
    await site.revokeConsent()
    expect(await site.status(draft, change, write)).toBe(401)
    expect(await site.status(draft, { ...change, ...fresh() }, write)).toBe(401)
    expect(await site.status(review, { campaign_id }, read)).toBe(401)
    expect((await site.api(path + '/review')).draftReceipts).toEqual(removed.draft_receipts)
    expect(site.marketing()).toHaveLength(0)
  })
})

test('[EXP-001][SURFACE-004] keep test choices explicit and disclose no draft facts on held or refused reads', async () => {
  await newsletter([], async site => {
    const schema = (await site.tools(write)).find(tool => tool.name === draft).inputSchema
    expect(schema.properties.subject_test).toBeDefined()
    const original = await site.draft({ ...content, send_at: tomorrow(), subject_test: testPlan })
    const { campaign_id } = original
    expect(original.tracking_enabled).toBe(false)
    expect(original.subject_test).toMatchObject({ ...testPlan, sample: 0, remainder: 0, audience_sufficient: false })
    expect(original.blockers).toContainEqual(expect.objectContaining({ check: 'experiment.subject-lines',
      says: expect.stringContaining('click tracking') }))
    const save = args => site.tool(draft, { campaign_id, ...args, ...fresh() }, write)
    const edited = await save({ ...content, subject: 'Market dates' })
    expect(edited.subject_test).toEqual(original.subject_test)
    const { segment } = await site.api('/api/audience/segments', 'POST', { name: 'Empty', exclusionRulesJson: '[]',
      inclusionRuleJson: JSON.stringify({ version: 1, operator: 'all', predicates: [
        { sourceType: 'contact', field: 'emailStatus', comparator: 'eq', value: 'unsubscribed' }] }) })
    const selected = await save({ audience_id: segment.id })
    expect(selected).toMatchObject({ audience: { id: segment.id }, subject_test: original.subject_test,
      tracking_enabled: false, subject: edited.subject, scheduled_at: original.scheduled_at })
    const before = await site.review(campaign_id)
    for (const change of [
      { subjects: ['Duplicate', ' Duplicate '] }, { subjects: ['One'] }, { subjects: ['One', 'Two\nThree'] },
      { subjects: ['One', '{{displayName}}'] }, { subjects: ['One', '*|FNAME|*'] }, { defaultVariant: 2 },
      { durationMinutes: 0 }, { audiencePercent: 50.5 }, { minimumClickPercent: 0 }, { sample: 2 },
    ]) {
      const answer = await site.call(draft, { campaign_id, subject_test: { ...testPlan, ...change }, ...fresh() }, write)
      expect(answer.result._meta['com.runeditrun/error']).toMatchObject({ code: 'invalid_arguments', field: 'subject_test' })
    }
    expect(error(await site.call(draft, { campaign_id, audience_id: 'newsletter', subject_test: null, ...fresh() }, write)))
      .toBe('invalid_arguments')
    expect(await site.review(campaign_id)).toEqual(before)
    const db = await site.database('DB')
    const evidence = await db.prepare('SELECT detail_json FROM lifecycle_audit_entries WHERE id=?').bind(selected.receipt_id).first()
    expect(evidence.detail_json).not.toMatch(/Saturday market|example.test|emailStatus|<p>/)
    const hidden = async () => {
      const answer = await site.call(review, { campaign_id }, read)
      expect(answer.result?.structuredContent).toBeUndefined()
      expect(JSON.stringify(answer.body)).not.toMatch(/subject_test|Saturday market|Market dates|eligible_count|review_digest|draft_receipts/)
      return answer
    }
    await site.policy([{ id: 'hold', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    expect((await hidden()).result.resultType).toBe('input_required')
    await site.policy([{ id: 'deny', class: '*', do: 'blocked' }])
    expect(error(await hidden())).toBe('policy_blocked')
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }])
    await site.control('/agents/api/pause', { paused: true })
    expect(error(await hidden())).toBe('agents_paused')
    const remove = () => site.call(draft, { campaign_id, subject_test: null, ...fresh() }, write)
    expect(error(await remove())).toBe('agents_paused')
    await site.control('/agents/api/pause', { paused: false })
    await site.stop()
    expect((await hidden()).status).toBe(401)
    expect((await remove()).status).toBe(401)
    const owner = await site.api('/api/campaigns/' + campaign_id + '/review')
    expect(owner.draftReceipts).toEqual(before.draft_receipts)
    expect(owner.revision.subjectTest).toEqual(testPlan)
    expect(site.marketing()).toHaveLength(0)
  })
})
