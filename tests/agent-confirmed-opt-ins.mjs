import assert from 'node:assert/strict'

const day = 86_400_000, hour = 3_600_000
const iso = at => new Date(at).toISOString()
const date = at => iso(at).slice(0, 10)

/** Synthetic consent records written into the disposable installation. Every count below is read back through mango.audiences.list. */
async function seed(db, start) {
  const at = (days, hours = 0) => start + days * day + hours * hour
  // Mango has recorded this list from the day before the window.
  await db.prepare("UPDATE list_growth_baseline SET covered_from=? WHERE channel='email'").bind(at(-1)).run()
  const evidence = [
    // [id, address, list, required, occurred, confirmed, link: undefined none | {confirmed, expires}, method]
    ['e1', 'a1', 'newsletter', 1, at(0, 1), at(0, 2), { confirmed: at(0, 2) }],
    ['e2', 'a1', 'newsletter', 1, at(2), at(2, 1), { confirmed: at(2, 1) }], // a repeat confirmation for a1
    ['e3', 'a2', 'newsletter', 1, at(1, 1), at(1, 3), { confirmed: at(1, 3) }],
    ['e4', 'a2', 'newsletter', 1, at(1, 2), null, { confirmed: null, expires: at(4) }], // duplicate submission
    ['e5', 'a3', 'newsletter', 1, at(0, -1), at(0), { confirmed: at(0) }], // confirmed exactly at from
    ['e6', 'a4', 'newsletter', 1, at(2), at(3), { confirmed: at(3) }], // confirmed exactly at to
    ['e7', 'a5', 'newsletter', 1, at(2, 1), null, { confirmed: null, expires: Date.now() + 7 * day }], // pending
    ['e8', 'a6', 'newsletter', 0, at(1), at(1)], // single opt-in, no confirmation step
    ['e9', 'a7', 'newsletter', 1, at(1), at(2), undefined, 'csv-import'], // the earlier platform's confirmation time
    ['e10', 'a9', 'newsletter', 1, at(0, 1), null, { confirmed: null, expires: at(0, 3) }], // link lapsed
    ['f1', 'a1', 'product-updates', 1, at(1), at(1, 1), { confirmed: at(1, 1) }],
  ]
  const created = Date.now()
  for (const [id, who, list, required, occurred, confirmed, link, method = 'hosted-signup-form'] of evidence) {
    await db.prepare(`INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,sms_program,message_category,frequency_disclosure,
      destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
      VALUES(?,?,'email',?,'Synthetic sender',NULL,?,'Weekly','Not provided',?,'Synthetic fixture','Synthetic consent text','v1',?,?,?,?,?)`)
      .bind(`optin-${id}`, `optin-contact-${who}`, `${who}@optins.example.test`, list, method, occurred, required, confirmed, created, created).run()
    if (link) await db.prepare(`INSERT INTO consent_confirmations(id,consent_evidence_id,contact_id,channel,token_digest,sent_at,expires_at,confirmed_at,created_at,updated_at)
      VALUES(?,?,?,'email',?,?,?,?,?,?)`).bind(`optin-${id}_confirmation`, `optin-${id}`, `optin-contact-${who}`, `optin-digest-${id}`, occurred,
      link.expires ?? occurred + 7 * day, link.confirmed, created, created).run()
  }
  // A subscribed address with no consent record at all: missing evidence is never counted.
  await db.prepare(`INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at)
    VALUES('optin-contact-a8','a8@optins.example.test','','subscribed','non-subscribed',?,?,?)`).bind(at(1), created, created).run()
}

export default async function verifyConfirmedOptIns({ tool, database }) {
  async function read(args) {
    const answer = await tool('mango.audiences.list', args)
    assert.equal(answer.status, 200)
    assert.equal(Boolean(answer.result.isError), false)
    return answer.result.structuredContent.confirmed_opt_ins
  }
  const start = Math.floor(Date.now() / day) * day - 20 * day
  await seed(await database('DB'), start)
  const window = { from: date(start), to: date(start + 3 * day) }

  const counted = await read(window)
  assert.equal(counted.status, 'complete')
  assert.deepEqual(counted.window, { from: iso(start), to: iso(start + 3 * day) })
  assert.ok(Date.parse(counted.as_of) >= start + 20 * day)
  assert.match(counted.source, /consent_evidence/)
  assert.match(counted.definition, /first affirmative confirmation/)
  assert.deepEqual(counted.coverage, { from: iso(start - day), through: iso(start + 3 * day), gaps: [] })
  // a1, a2 (once, despite a duplicate submission), a3 (at from), a7 (imported); not a4 (at to), a5 (pending), a6 (single opt-in), a8 (no record), a9 (lapsed).
  assert.equal(counted.confirmed, 5)
  assert.deepEqual(counted.confirmation_rate, { numerator: 5, denominator: 7, rate: 5 / 7 })
  assert.deepEqual(counted.excluded, { pending: 1, unconfirmed: 1, duplicate_submissions: 2, repeat_confirmations: 1, single_opt_in: 1 })
  assert.deepEqual(counted.by_list, [
    { list: 'newsletter', audience_id: 'newsletter', confirmed: 4,
      by_confirmation_date: [{ date: date(start), confirmed: 2 }, { date: date(start + day), confirmed: 1 }, { date: date(start + 2 * day), confirmed: 1 }],
      confirmed_by: { confirmation_link: 3, imported_confirmation_time: 1 }, repeat_confirmations: 1,
      submissions: { addresses: 6, confirmed: 4, pending: 1, unconfirmed: 1, duplicate_submissions: 2 }, single_opt_in_not_counted: 1 },
    { list: 'product-updates', confirmed: 1, by_confirmation_date: [{ date: date(start + day), confirmed: 1 }],
      confirmed_by: { confirmation_link: 1, imported_confirmation_time: 0 }, repeat_confirmations: 0,
      submissions: { addresses: 1, confirmed: 1, pending: 0, unconfirmed: 0, duplicate_submissions: 0 }, single_opt_in_not_counted: 0 },
  ])

  // The boundaries: a4, confirmed exactly at the old `to`, opens the next window; the day before holds a complete zero.
  const next = await read({ from: date(start + 3 * day), to: date(start + 4 * day), list: 'newsletter' })
  assert.equal(next.status, 'complete')
  assert.deepEqual([next.confirmed, next.by_list[0].by_confirmation_date], [1, [{ date: date(start + 3 * day), confirmed: 1 }]])
  const zero = await read({ from: date(start - day), to: date(start), list: 'newsletter' })
  assert.deepEqual([zero.status, zero.confirmed, zero.by_list[0].by_confirmation_date], ['complete', 0, []])
  assert.deepEqual(zero.confirmation_rate, { numerator: 1, denominator: 1, rate: 1 }) // a3 submitted that day and confirmed at midnight

  // Before coverage, or still open: partial, with the numbers Mango holds and why they may be short.
  const early = await read({ from: date(start - 5 * day), to: date(start + 3 * day) })
  assert.equal(early.status, 'partial')
  assert.equal(early.confirmed, 5)
  assert.match(early.coverage.gaps[0], /coverage starts/)
  const open = await read({ from: date(start), to: date(start + 40 * day) })
  assert.equal(open.status, 'partial')
  assert.match(open.coverage.gaps[0], /still open/)
  assert.equal(Date.parse(open.coverage.through), Date.parse(open.as_of))
  assert.equal((await read({})).status, 'partial') // the default 30 days start before this installation's coverage

  // A list Mango never held is no source, with no count to misread as zero.
  const waitlist = await read({ list: 'waitlist' })
  assert.equal(waitlist.status, 'no_source')
  assert.equal('confirmed' in waitlist, false)
  assert.match(waitlist.needed, /confirmation time/)

  const backwards = await tool('mango.audiences.list', { from: window.to, to: window.from })
  assert.equal(backwards.result?._meta?.['com.runeditrun/error']?.code, 'invalid_arguments')
  assert.equal(backwards.result?._meta?.['com.runeditrun/error']?.field, 'from')
  await verifySignupCohorts(await database('DB'), tool, window, start)
  console.log(`Mango counted ${counted.confirmed} confirmed opt-ins over ${counted.by_list.length} lists, `
    + `leaving out pending, lapsed, duplicate and single opt-in records, and told complete zero, partial and no source apart.`)
}

// Use the same two lists and consent records as the audience read. The first
// reader returns through Search, but their first confirmation was Social.
async function verifySignupCohorts(db, tool, window, start) {
  const run = (sql, ...values) => db.prepare(sql).bind(...values).run()
  await run(`INSERT INTO signup_form_captures(id,evidence_id,device,page,source,confirmed_at,confirmation_required,resubscribe)
    SELECT id,id,'Desktop','/subscribe',CASE id WHEN 'optin-e1' THEN 'Social' WHEN 'optin-e4' THEN 'Paid'
      WHEN 'optin-e5' THEN destination ELSE 'Search' END,confirmed_at,1,0
    FROM consent_evidence WHERE id IN ('optin-e1','optin-e2','optin-e3','optin-e4','optin-e5')`)
  await run(`INSERT INTO campaign_revisions(id,campaign_id,version,state,name,email_subject,email_body,email_text,sms_body,
    sender_name,from_email,message_category,created_at,updated_at)
    VALUES('weekly','issue',1,'sent','Weekly','News','News','News','','Synthetic sender','news@example.test','newsletter',?,?)`, start, start)
  await run(`INSERT INTO recipient_steps(id,campaign_id,revision_id,step_id,contact_id,contact_identity_key,channel,destination,
    idempotency_key,transport_disposition,send_by_at,created_at,updated_at)
    SELECT id,'issue','weekly','step',contact_id,contact_id,'email',destination,id,'delivered',?,?,?
    FROM consent_evidence WHERE id IN ('optin-e1','optin-e3')`, start + 6 * day, start, start)
  // Two later human clicks, a scanner and a human click before confirmation.
  for (const [id, recipient, offset, automated] of [['one','e1',4,0], ['two','e1',5,0], ['bot','e3',4,1], ['early','e3',1,0]]) {
    await run(`INSERT INTO link_click_facts(id,recipient_step_id,request_digest,occurred_at,automated,created_at)
      VALUES(?,?,?,?,?,?)`, id, 'optin-' + recipient, id, start + offset * day, automated, start + offset * day)
  }
  await run(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at)
    SELECT id,contact_id,destination,'unsubscribed',?,?,? FROM consent_evidence WHERE id='optin-e1'`, start + 6 * day, start, start + 6 * day)
  async function report(args = window) {
    const answer = await tool('mango.newsletter.report', args)
    assert.equal(answer.status, 200)
    const cohorts = answer.result.structuredContent.signup_cohorts
    assert.equal(cohorts.status, 'complete')
    assert.ok(!/optin-|@|Synthetic sender/.test(JSON.stringify(cohorts)))
    const ids = cohorts.rows.map(row => row.audience_id)
    assert.ok(ids.every(id => typeof id === 'string' && id.length > 0))
    assert.equal(new Set(ids).size, ids.length)
    return cohorts.rows.map(({ audience_id, ...counts }) => counts)
  }
  const rows = await report()
  const base = { list: 'newsletter', confirmed_by: 'confirmation_link', confirmed: 1, engaged: 0, automated_only: 0, opted_out: 0 }
  assert.deepEqual(rows, [
    { ...base, source: 'Search', automated_only: 1 },
    { ...base, source: 'Social', engaged: 1, opted_out: 1 },
    { ...base, source: 'unknown' },
    { ...base, source: 'unknown', confirmed_by: 'imported_confirmation_time' },
    { ...base, list: 'product-updates', source: 'unknown', opted_out: 1 },
  ])
  assert.deepEqual(await report(), rows)
  assert.deepEqual(await report({ ...window, list: 'product-updates' }), rows.slice(-1))
  // Two sources claim the same first confirmation instant. Neither wins.
  for (const table of ['consent_confirmations', 'consent_evidence']) {
    await run(`UPDATE ${table} SET confirmed_at=? WHERE id=?`, start + day + 3 * hour, table === 'consent_evidence' ? 'optin-e4' : 'optin-e4_confirmation')
  }
  assert.deepEqual(await report({ from: date(start + day), to: date(start + 2 * day), list: 'newsletter' }),
    [{ ...base, source: 'unknown', automated_only: 1 }])
}
