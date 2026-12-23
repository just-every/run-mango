import { test, expect } from '@playwright/test'
import { providerEdge } from '../go-live/edge'
import { eventSigner } from '../go-live/sendgrid-events'
import { agentInstallation } from './agent-installation.mjs'
import { commit, error, fresh, schedule, sendScope } from './agent-newsletter'
import { tagReaders } from './contact-tags.flow'
import { observedSender, segmentReaders } from './segment-readers'

const property = (property: string, value: boolean) => ({ sourceType: 'contact', field: 'property', comparator: 'eq', property, value })
const weekly = {
  name: 'Weekly at the market',
  inclusion: { version: 1, operator: 'all', predicates: [], groups: [{ operator: 'any', predicates: [
    property('market', true), { sourceType: 'contact', field: 'tags', comparator: 'contains', value: 'guest' },
  ] }] },
  exclusions: [{ version: 1, reason: 'On hold', predicate: property('hold', true) }],
}
const wider = { ...weekly, name: 'All stalls', inclusion: { version: 1, operator: 'all', predicates: [property('hold', false)] } }
const inspect = 'mango.segments.preview', save = 'mango.segments.manage', draft = 'mango.issues.draft'
const issue = { subject: 'Market this week', preheader: 'Local news', body_html: '<p>Seasonal fruit.</p>' }

test('[SEG-001][AUD-002][CAMP-004][CONT-015] dynamic membership, private rule copies, a frozen future approval and tags an agent sets', async () => {
  const edge = await providerEdge()
  let site
  try {
    site = await agentInstallation(edge, eventSigner())
    const { api } = site
    const member = await segmentReaders(site)
    const manager = await site.delegate('segments:read segments:write campaigns:read campaigns:write')
    const call = async (name, args) => {
      const response = await manager(name, args)
      expect(error(response)).toBeUndefined()
      expect(response.result.structuredContent).toBeTruthy()
      expect(/@|segment-reader-|Synthetic reader|contact_id|destination|\/l\//i.test(JSON.stringify(response.result))).toBe(false)
      return response.result.structuredContent
    }
    const invalid = { ...weekly, inclusion: { version: 1, operator: 'all', predicates: [{ ...property('market', true), value: 'true' }] } }
    expect(error(await manager(save, { action: 'create', definition: invalid, ...fresh() }))).toBe('invalid_arguments')
    const unavailable = await call(inspect, { definition: { ...weekly, inclusion: {
      version: 1, operator: 'all', predicates: [{ sourceType: 'order', field: 'count', comparator: 'gte', value: 1, lookbackDays: 30 }],
    } } })
    expect(unavailable).toMatchObject({ status: 'unavailable', member_count: null, eligible_count: null })
    // Tags from an older tool are often written with a colon.
    expect(await call(inspect, { definition: { ...weekly, exclusions: [], inclusion: { version: 1, operator: 'all', predicates: [
      { sourceType: 'contact', field: 'tags', comparator: 'contains', value: 'Clicked: reading corner' }] } } })).toMatchObject({ status: 'ok', member_count: 0 })
    // Channel eligibility and exact sender/category permission are separate native checks.
    const mismatch = { status: 'ok', member_count: 7, candidate_count: 8, excluded_count: 5, eligible_count: 3, consent_scope_matches: false }
    expect(await call(inspect, { definition: weekly })).toMatchObject({ ...mismatch, state: 'proposed' })
    // A shortened tag would leave out nobody, so the preview names it and the tag that was meant.
    await api('/api/audience/bulk', 'POST', { contactIds: ['segment-reader-1'], action: 'tag', value: 'No emails until Feb - promised' })
      .then(({ job }) => api('/api/audience/bulk/' + job.id + '/resume', 'POST', {}))
    const promise = value => ({ ...weekly, exclusions: [{ version: 1, reason: 'Promised', predicate: { sourceType: 'contact', field: 'tags', comparator: 'contains', value } }] })
    expect((await call(inspect, { definition: promise('no emails until Feb') })).unmatched_tags)
      .toEqual([{ tag: 'guest', similar: [] }, { tag: 'no emails until Feb', similar: ['No emails until Feb - promised'] }])
    const meant = await call(inspect, { definition: promise('No emails until Feb - promised') })
    expect(meant.unmatched_tags).toEqual([{ tag: 'guest', similar: [] }])
    expect(meant.audience_exclusions).toContainEqual({ reason: 'Promised', count: 1 })
    // Six readers confirmed the newsletter. One of them turned that topic off since and is no reader of it any more.
    const topic = { version: 1, operator: 'all', predicates: [{ sourceType: 'contact', field: 'topic', comparator: 'eq', channel: 'email', topicId: 'newsletter', value: true }] }
    expect(await call(inspect, { definition: { name: 'Newsletter readers', inclusion: topic, exclusions: [] } })).toMatchObject({ status: 'ok', member_count: 5, candidate_count: 5 })
    expect((await api('/api/audience/segments')).segments).toHaveLength(0)
    const created = await call(save, { action: 'create', definition: weekly, ...fresh() })
    const { segment_id, revision } = created
    const check = () => call(inspect, { segment_id })
    const saved = await check()
    const listed = await call('mango.audiences.list', {})
    expect(listed.audiences).toContainEqual({ id: segment_id, name: weekly.name, kind: 'saved_segment' })
    expect(saved).toMatchObject({ ...mismatch, revision, definition: weekly, state: 'active' })
    expect(saved.summary).toContain('any of')
    expect(saved.summary).toContain('Exclude contacts')
    expect((await api('/api/audience/segments/' + segment_id + '/members')).total).toBe(7)
    const audience = { audience_id: segment_id, segment_revision: revision }
    const send_at = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10) + 'T12:00'
    const blocked = await call(draft, { ...issue, ...audience, send_at, tracking_enabled: true, ...fresh() })
    expect(blocked.ready_to_approve).toBe(false)
    expect(blocked.blockers.map(row => row.check)).toContain('message.email-consent-scope')
    await api('/api/contacts/segment-reader-10/opt-out', 'POST', { channel: 'email' })
    const counts = { status: 'ok', member_count: 7, candidate_count: 8, excluded_count: 6, eligible_count: 2, consent_scope_matches: true }
    expect(await check()).toMatchObject(counts)
    const heldOut = [{ reason: 'On hold', count: expect.any(Number) }]
    expect((await check()).audience_exclusions).toEqual(expect.arrayContaining(heldOut))
    const first = await call(draft, { ...issue, ...audience, ...fresh() })
    expect(first.audience_exclusions).toEqual(expect.arrayContaining(heldOut))
    // Without a send time nothing can go out yet, though readers are there.
    expect(first.blockers.find(row => row.check === 'audience.eligible').next_step).toContain('waits for a send time. 2 readers could receive it now.')
    const campaign = { campaign_id: first.campaign_id }
    const review = () => call('mango.issues.review', campaign)
    const native = () => api('/api/campaigns/' + first.campaign_id + '/review')
    expect(first).toMatchObject({ state: 'draft', scheduled_at: null, tracking_enabled: false, ready_to_schedule: false,
      audience: { id: segment_id, eligible_count: 2 } })
    expect(first.audience.rules_changed).toBeUndefined()
    expect((await native()).steps).toEqual([])
    const db = await site.database('DB')
    const edited = await call(save, { action: 'edit', segment_id, revision, definition: wider, ...fresh() })
    expect((await check()).eligible_count).toBe(4)
    const tracked = await call(draft, { campaign_id: blocked.campaign_id, ...audience, segment_revision: edited.revision, ...fresh() })
    expect(tracked.tracking_enabled).toBe(true)
    expect(tracked.scheduled_at).toBe(blocked.scheduled_at)
    expect((await review()).audience).toMatchObject({ rules_changed: true, eligible_count: 2 })
    expect(error(await manager(draft, { ...campaign, ...audience, ...fresh() }))).toBe('revision_conflict')
    expect((await review()).saved_at).toBe(first.saved_at)
    const updated = await call(draft, { ...campaign, ...audience, segment_revision: edited.revision, ...fresh() })
    expect(updated).toMatchObject({ subject: first.subject, tracking_enabled: false, audience: { eligible_count: 4 } })
    const back = await call(save, { action: 'reverse', segment_id, revision: edited.revision, ...fresh() })
    expect((await check()).definition).toEqual(weekly)
    const timed = await call(draft, { ...issue, ...campaign, ...audience, segment_revision: back.revision, send_at, ...fresh() })
    expect(timed.tracking_enabled).toBe(false)
    await observedSender(db)
    const before = await review()
    expect(before.ready_to_approve).toBe(true)
    expect(before.authority.scope_present).toBe(false)
    expect((await manager(schedule, commit(before))).status).toBe(403)
    const scheduleOnly = args => site.call(schedule, args, sendScope)
    await member(1, false)
    await member(3, true)
    expect(await check()).toMatchObject(counts)
    const swapped = await review()
    expect(swapped.audience.eligible_count).toBe(2)
    expect(swapped.review_digest).not.toBe(before.review_digest)
    expect(error(await scheduleOnly(commit(before)))).toBe('approval_evidence_changed')
    await api('/api/contacts/segment-reader-3/opt-out', 'POST', { channel: 'email' })
    expect(await check()).toMatchObject({ member_count: 7, eligible_count: 1 })
    let { receipt } = await api('/api/contacts/segment-reader-3', 'DELETE')
    while (receipt.state === 'pending') ({ receipt } = await api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST'))
    expect(receipt.state).toBe('complete')
    expect(await check()).toMatchObject({ member_count: 6, eligible_count: 1 })
    expect((await db.prepare("SELECT count(*) n FROM surviving_opt_outs WHERE channel='email' AND reason='erasure-opt-out'").first()).n).toBe(1)
    expect((await db.prepare("SELECT count(*) n FROM consent_evidence WHERE contact_id='segment-reader-3'").first()).n).toBe(0)
    const current = await review()
    expect(current).toMatchObject({ state: 'draft', audience: { eligible_count: 1 }, open_tracking_enabled: false })
    const frozen = async () => (await (await site.database('DB')).prepare('SELECT contact_id,attempt_count FROM recipient_steps WHERE revision_id=?')
      .bind(current.revision_id).all()).results
    expect(await frozen()).toEqual([])
    site.queues.hold()
    const commitment = commit(current)
    expect((await scheduleOnly(commitment)).result.structuredContent).toMatchObject({ scheduled: true, recipients: 1 })
    const approval = async () => (await site.tool('mango.issues.eligibility', {
      ...campaign, revision_id: current.revision_id,
    }, 'reports:eligibility')).evidence
    expect((await approval()).atApproval).toBe(1)
    const original = [{ contact_id: 'segment-reader-2', attempt_count: 0 }]
    expect(await frozen()).toEqual(original)
    await member(1, true)
    const expanded = await call(save, { action: 'edit', segment_id, revision: back.revision, definition: wider, ...fresh() })
    expect((await check()).eligible_count).toBe(3)
    const retired = await call(save, { action: 'retire', segment_id, revision: expanded.revision, ...fresh() })
    expect((await check()).state).toBe('retired')
    const restored = await call(save, { action: 'reverse', segment_id, revision: retired.revision, ...fresh() })
    expect(await check()).toMatchObject({ revision: restored.revision, definition: wider, member_count: 8, eligible_count: 3 })
    expect((await db.prepare("SELECT count(*) n FROM contacts WHERE id='segment-reader-3'").first()).n).toBe(0)
    expect(error(await manager(draft, { ...campaign, audience_id: segment_id, ...fresh() }))).toBe('invalid_arguments')
    await site.reopen()
    expect((await scheduleOnly(commitment)).result.structuredContent).toMatchObject({ scheduled: true, recipients: 1 })
    expect(await frozen()).toEqual(original)
    expect((await approval()).atApproval).toBe(1)
    const frozenRevision = (await native()).revision
    expect(JSON.parse(frozenRevision.inclusionRuleJson)).toEqual(weekly.inclusion)
    expect(frozenRevision.trackingEnabled).toBe(false)
    await api('/api/campaigns/' + first.campaign_id + '/cancel', 'POST', {})
    await tagReaders(site, { id: segment_id, members: 8 })
    expect(edge.sends).toHaveLength(0)
    expect(edge.unexpected).toHaveLength(0)
  } finally {
    try { await site?.close() } finally { await edge.close() }
  }
})
