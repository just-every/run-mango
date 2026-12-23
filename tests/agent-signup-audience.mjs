import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// Reuse the previous journey's imported, unattributed and boundary confirmations.
// Add a matching source on a second list, and make the controls eligible, including the conflicting first origins.
async function controls(db) {
  await db.prepare("UPDATE consent_evidence SET message_category='product-updates' WHERE id='optin-e6'").run()
  await db.prepare(`INSERT INTO signup_form_captures(id,evidence_id,device,page,source,confirmed_at,confirmation_required,resubscribe)
    SELECT id,id,'Desktop','/subscribe','Social',confirmed_at,1,0 FROM consent_evidence WHERE id='optin-e6'`).run()
  await db.prepare(`INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at)
    SELECT contact_id,destination,'','subscribed','non-subscribed',confirmed_at,created_at,updated_at
    FROM consent_evidence WHERE id IN ('optin-e3','optin-e5','optin-e6','optin-e9')`).run()
  await db.prepare(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at)
    SELECT id,contact_id,destination,'subscribed',confirmed_at,created_at,updated_at
    FROM consent_evidence WHERE id IN ('optin-e3','optin-e5','optin-e6','optin-e9')`).run()
}

export default async function verifySignupAudience({ request, origin, cookie, tool, database, mail, email }) {
  const db = await database('DB')
  const http = (path, method, body) => request(origin + path, { method, body: JSON.stringify(body), headers: {
    Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.61', ...(path.startsWith('/api/') ? { Cookie: cookie } : {}),
  } })
  async function json(path, method = 'GET', body) {
    const response = await http(path, method, body)
    assert.ok(response.ok, `HTTP ${response.status}`)
    return response.json()
  }
  async function call(name, args) {
    const answer = await tool('mango.' + name, args)
    assert.equal(answer.status, 200)
    assert.ok(!answer.result.isError && answer.result.structuredContent)
    assert.ok(!/@|optin-contact-|consent\/confirm/.test(JSON.stringify(answer.result)))
    return answer.result.structuredContent
  }
  const report = async (args = {}) => (await call('newsletter.report', args)).signup_cohorts
  const preview = async audience_id => (await call('audiences.list', { audience_id })).preview
  const contact = () => db.prepare('SELECT id FROM contacts WHERE email=?').bind(email).first()
  const draft = args => call('issues.draft', { ...args, idempotency_key: randomUUID() })

  await controls(db)
  await json('/api/settings/sender', 'PUT', { displayName: 'Synthetic sender', fromEmail: 'news@example.test',
    replyToEmail: 'reply@example.test', physicalAddress: '10 Sample Road, Example, TX 75001' })
  async function signup(medium) {
    const { disclosure } = await json('/subscribe/info')
    const { receipt } = await json('/subscribe/info', 'POST', { embedded: false, medium })
    // The real installation paces even confirmation mail. Wait for its next slot.
    const { due } = await db.prepare('SELECT MAX(next_at) AS due FROM provider_pacing').first()
    const delay = Number(due) - Date.now()
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, Math.ceil(delay) + 20))
    const prior = mail.read().length
    const submitted = await http('/subscribe', 'POST', { email, consent: true, disclosure, formReceipt: receipt, 'cf-turnstile-response': randomUUID() })
    assert.equal(submitted.status, 202)
    await submitted.body?.cancel()
    // The visitor has the answer before the confirmation leaves.
    for (let wait = 0; wait < 200 && mail.read().length === prior; wait++) await new Promise(resolve => setTimeout(resolve, 50))
    assert.equal(mail.read().length, prior + 1)
    const path = mail.read().at(-1).text.match(/\/consent\/confirm\/[^\s]+/)?.[0]
    assert.ok(path)
    const page = await http(path, 'GET')
    assert.equal(page.status, 200)
    await page.body?.cancel()
    return async () => {
      const confirmed = await http(path, 'POST', { confirm: true })
      assert.equal(confirmed.status, 200)
      await confirmed.body?.cancel()
    }
  }

  const social = rows => rows.find(row => row.list === 'newsletter' && row.source === 'Social')
  const since = new Date().toISOString()
  const confirm = await signup('social')
  assert.equal(social((await report()).rows).confirmed, 1) // historic opt-out only, even after GET
  await confirm()
  const first = await contact()
  const { rows, window } = await report()
  const chosen = social(rows)
  // Only this reader qualifies inside the shorter window. Erasure will retire its ID.
  const recent = social((await report({ from: since, to: window.to })).rows)
  assert.equal(recent.confirmed, 1)
  assert.equal((await preview(recent.audience_id)).eligible_count, 1)
  const scope = { ...window, list: 'newsletter', source: 'Social', confirmed_by: 'confirmation_link' }
  assert.deepEqual([chosen.confirmed, chosen.opted_out], [2, 1])
  assert.deepEqual(social((await report(window)).rows), chosen)
  const selection = { audience_id: chosen.audience_id }
  const original = await preview(chosen.audience_id)
  assert.deepEqual(original.signup_cohort, scope)
  assert.deepEqual([original.status, original.candidate_count, original.eligible_count], ['ok', 1, 1])
  const other = rows.find(row => row.list === 'product-updates' && row.source === 'Social')
  const unknown = rows.filter(row => row.list === 'newsletter' && row.source === 'unknown')
  assert.deepEqual(unknown.map(row => row.confirmed_by), ['confirmation_link', 'imported_confirmation_time'])
  for (const row of [other, ...unknown]) {
    const control = await preview(row.audience_id)
    assert.deepEqual(control.signup_cohort, { ...window, list: row.list, source: row.source, confirmed_by: row.confirmed_by })
    assert.equal(control.eligible_count, row === unknown[0] ? 2 : 1)
  }

  const body = { subject: 'Social signup news', body_html: '<p>Hello.</p>' }
  const create = { ...body, ...selection, idempotency_key: randomUUID() }
  const saved = await call('issues.draft', create)
  assert.deepEqual(await call('issues.draft', create), saved)
  const campaign = { campaign_id: saved.campaign_id }
  const review = () => call('issues.review', campaign)
  assert.equal(saved.state, 'draft')
  assert.equal(saved.saved, true)
  assert.equal(saved.ready_to_approve, false)
  assert.deepEqual(saved.audience, { ...original, selection_recorded: true })
  const path = '/api/campaigns/' + saved.campaign_id + '/review'
  const native = await json(path)
  assert.deepEqual(native.steps, [])
  assert.equal(native.attribution.revisionApprover, null)
  assert.ok(native.revision.senderName === 'Synthetic sender')
  assert.ok(!native.revision.inclusionRuleJson.includes(first.id) && !native.revision.inclusionRuleJson.includes('@'))
  assert.match(native.revision.audienceRule, /Social/)
  assert.ok(native.revision.audienceRule.includes(scope.from) && native.revision.audienceRule.includes(scope.to))
  const { inclusionRuleJson, exclusionRulesJson, messageCategory, senderName } = native.revision
  const reproduce = (rule = inclusionRuleJson) => json('/api/campaign-authoring/audience', 'POST', {
    campaignId: saved.campaign_id, inclusionRuleJson: rule, exclusionRulesJson, messageCategory, senderName, channels: ['email'],
  })
  const reproduced = await reproduce()
  assert.equal(reproduced.eligibleCount, original.eligible_count)
  assert.ok(!JSON.stringify(reproduced).includes('@'))
  // An older parser drops properties it does not know. Losing the scope must
  // make eligibility unavailable, even though the underlying topic has readers.
  const stripped = JSON.parse(inclusionRuleJson)
  delete stripped.predicates[0].signupCohort
  const unavailable = await reproduce(JSON.stringify(stripped))
  assert.deepEqual([unavailable.status, unavailable.eligibleCount], ['unavailable', null])
  stripped.predicates[0].field = 'topic'
  assert.equal((await reproduce(JSON.stringify(stripped))).eligibleCount, 4)
  const legacy = JSON.parse(inclusionRuleJson)
  legacy.predicates[0].field = 'topic'
  assert.equal((await reproduce(JSON.stringify(legacy))).eligibleCount, 1)
  for (const invalid of [{ audience_id: 'missing-audience' }, { audience_id: 'signup:invalid' }, { ...selection, signup_cohort: scope }, { signup_cohort: { ...scope, list: 'missing' } },
    { audience_id: chosen.audience_id + ':extra' }, { signup_cohort: { ...scope, source: 'invented' } },
    { signup_cohort: { ...scope, from: scope.to } }, { signup_cohort: { ...scope, confirmed_by: 'imported_confirmation_time' } }]) {
    const answer = await tool('mango.issues.draft', { ...campaign, ...invalid, idempotency_key: randomUUID() })
    assert.equal(answer.result?._meta?.['com.runeditrun/error']?.code, 'invalid_arguments')
  }
  assert.equal((await review()).saved_at, saved.saved_at)
  const switched = await draft({ ...campaign, audience_id: other.audience_id })
  assert.equal(switched.audience.eligible_count, 1)
  assert.equal((await json(path)).revision.messageCategory, 'product-updates')
  // A topic opt-out can exclude a reader whose email channel remains subscribed.
  await db.prepare("INSERT INTO subscriber_preferences(contact_id,revision,updated_at) VALUES('optin-contact-a4','optout',?)").bind(Date.now()).run()
  await db.prepare("INSERT INTO subscriber_topic_opt_outs(contact_id,sender,topic,occurred_at) VALUES('optin-contact-a4','Synthetic sender','product-updates',?)").bind(Date.now()).run()
  const excluded = (await review()).audience
  assert.deepEqual([excluded.candidate_count, excluded.excluded_count, excluded.eligible_count], [1, 1, 0])
  const restored = await draft({ ...campaign, signup_cohort: scope })
  assert.deepEqual(restored.audience, saved.audience)
  assert.equal(restored.revision_id, saved.revision_id)
  assert.equal((await json(path)).revision.emailBody, native.revision.emailBody)
  assert.deepEqual((await draft({ ...body, ...campaign, subject: 'Edited issue' })).audience, saved.audience)
  assert.deepEqual((await review()).audience, saved.audience)

  await json('/api/contacts/' + first.id + '/opt-out', 'POST', { channel: 'email' })
  assert.equal((await review()).audience.eligible_count, 0)
  assert.equal((await reproduce()).eligibleCount, 0)
  assert.equal(social((await report(window)).rows).opted_out, 2)
  let { receipt } = await json('/api/contacts/' + first.id, 'DELETE')
  while (receipt.state === 'pending') {
    receipt = (await json('/api/audience/erasures/' + receipt.reference + '/resume', 'POST')).receipt
  }
  assert.equal(receipt.state, 'complete')
  assert.ok(!await contact())
  assert.equal(social((await report(window)).rows).confirmed, 1)
  const beforeStale = await review()
  const stale = await tool('mango.issues.draft', { ...campaign, audience_id: recent.audience_id, idempotency_key: randomUUID() })
  assert.equal(stale.result?._meta?.['com.runeditrun/error']?.code, 'invalid_arguments')
  assert.equal((await review()).saved_at, beforeStale.saved_at)
  const reconfirm = await signup('search')
  assert.equal((await review()).audience.eligible_count, 0)
  await reconfirm()
  assert.ok((await contact()).id !== first.id)
  const search = (await report({ from: scope.to })).rows.find(row => row.source === 'Search')
  assert.equal((await preview(search.audience_id)).eligible_count, 1)
  const final = await review()
  assert.deepEqual(final.audience.signup_cohort, scope)
  assert.equal(final.audience.eligible_count, 0)
  assert.equal((await reproduce()).eligibleCount, 0)
  assert.equal(final.state, 'draft')
  assert.deepEqual((await json(path)).steps, [])
  console.log('Mango previewed and saved one eligible Social signup, excluded it after opt-out, and kept the erased address’s new Search signup outside the draft.')
}
