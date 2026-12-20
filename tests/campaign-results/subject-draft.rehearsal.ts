import { test, expect } from '@playwright/test'
import { error, fresh, sendTime } from './agent-newsletter'
import { plan } from './delegation'
import { withWorkerBuilds } from './worker-builds'

test('[EXP-001][SURFACE-002] retain the proposal, original keys and receipts on .30, upgrade, return and upgrade', async () => {
  const parent = process.env.MANGO_PREVIOUS_DIST
  if (!parent) throw new Error('Set MANGO_PREVIOUS_DIST to the unmodified v0.5.30 dist')
  await withWorkerBuilds(parent, async (site, upgrade, rollback) => {
    const draft = 'mango.issues.draft', write = 'campaigns:write'
    const save = args => site.tool(draft, args, write)
    const original = { subject: 'Market news', body_html: '<p>See the <a href="https://shop.example.test/market">market</a>.</p>',
      send_at: sendTime(Date.now() + 86400000).slice(0, 10) + 'T10:00', audience_id: 'newsletter', ...fresh() }
    // The old door ignores the undeclared field even though the content save succeeds.
    const attempted = { ...original, subject_test: plan }
    const ignored = await save(attempted)
    const { campaign_id, revision_id } = ignored
    const review = () => site.review(campaign_id)
    expect(ignored.subject_test).toBeNull()
    expect((await site.owner(campaign_id)).revision.subjectTest).toBeNull()
    await site.api('/api/campaign-revisions/' + revision_id, 'PATCH', { subjectTest: plan })
    const oldEdit = { campaign_id, audience_id: 'newsletter', ...fresh() }
    const oldReceipt = await save(oldEdit)
    const previous = await review()
    expect(previous.subject_test).toMatchObject(plan)
    expect(previous.draft_receipts.map(row => row.status)).toEqual(['unchanged', 'superseded'])

    await upgrade()
    // Only the declared arguments were bound to the .30 key. Recognizing
    // the extra field must never turn that old call into a new effect.
    expect(error(await site.call(draft, attempted, write))).toBe('idempotency_conflict')
    expect(await save(original)).toEqual(ignored)
    expect(await save(oldEdit)).toEqual(oldReceipt)
    expect(await review()).toMatchObject(previous)
    const edit = { campaign_id, subject_test: { ...plan, defaultVariant: 1 }, ...fresh() }
    const receipt = await save(edit)
    const current = await review()
    expect(current.subject_test).toMatchObject({ ...edit.subject_test, default_subject: plan.subjects[1] })
    expect(current.draft_receipts.map(row => row.status)).toEqual(['unchanged', 'superseded', 'superseded'])
    const retained = async () => {
      const db = await site.database('DB')
      const rows = async sql => (await db.prepare(sql).all()).results
      return JSON.stringify([
        await rows('SELECT * FROM agent_door_calls ORDER BY agent,key'),
        await rows("SELECT * FROM lifecycle_audit_entries WHERE action='agent.draft-prepared' ORDER BY id"),
        await rows("SELECT * FROM agent_door_usage WHERE classes LIKE '%external%' ORDER BY decision_id"),
      ])
    }
    const snapshot = await retained()
    await rollback()
    expect(await save(attempted)).toEqual(ignored)
    expect(await save(oldEdit)).toEqual(oldReceipt)
    expect(error(await site.call(draft, edit, write))).toBe('idempotency_conflict')
    expect(await review()).toMatchObject({ revision_id, saved_at: current.saved_at, review_digest: current.review_digest,
      subject_test: edit.subject_test, tracking_enabled: false, draft_receipts: current.draft_receipts })
    expect(await retained() === snapshot).toBe(true)
    await upgrade()
    expect(await save(edit)).toEqual(receipt)
    expect(await review()).toEqual(current)
    expect(await retained() === snapshot).toBe(true)
    expect((await site.report(campaign_id)).results).toBeUndefined()
    expect(site.marketing()).toHaveLength(0)
  })
})
