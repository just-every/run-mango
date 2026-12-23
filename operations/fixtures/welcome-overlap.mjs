import assert from 'node:assert/strict';
import { autonomousPolicy, heldPolicy } from '../../src/vendor/base/agent-door/conformance/crypto.mjs';
import { revocableAccess } from './agent-queues.mjs';
import { at, checkStores, site, withheld as checkWithheld } from './preferences.mjs';

const tool = 'mango.subscribers.welcome', scope = 'welcome:read';
const readers = ['private-reader', 'other-reader'];
const iso = ms => new Date(ms).toISOString();
// A position is a small integer that also occurs in ordinary audit fields.
const secretOf = ({ position, ...fields }) => fields;
const withheld = (answer, args, code) =>
  checkWithheld(answer, secretOf(args), code);
const day = 86400000, windowMs = 6 * 3600000;

// Populated history only. Neither activate a series nor run the scheduler.
async function populate(db, c, start, { offsets = [15_000, 75_000], members = readers, settled = false, past = 0 } = {}) {
  const at = start - day - 60_000, end = at + 30 * day;
  const owner = await db.prepare('SELECT sponsor FROM agent_door_agents WHERE id=?').bind(c.agentId).first('sponsor');
  const sql = (query, ...args) => db.prepare(query).bind(...args);
  const writes = [
    sql("UPDATE consent_evidence SET message_category='newsletter' WHERE brand_or_legal_sender='Orchard'"),
    sql(`INSERT INTO lifecycle_audit_entries VALUES
      ('choice','choice','setting','welcome','welcome.delegation','operator',?,?,?,?)`,
      owner, JSON.stringify({ business: c.business }), at, at),
  ];
  // Extra settled runs let one selected reader exceed the per-read history window.
  for (const flow of ['earlier', 'current', ...Array.from({ length: past }, (_, i) => 'past-' + i)]) {
    const archived = flow.startsWith('past-');
    const old = flow !== 'current', decision = 'activation-' + flow;
    writes.push(
      sql('INSERT INTO flow_draft_revisions VALUES (?,?,?,?,?)', flow, flow, '{}', owner, at),
      sql(`INSERT INTO agent_door_audit(id,at,agent,classes,row) VALUES (?,?,?,'[]',?)`,
        decision, iso(at), c.agentId, JSON.stringify({ door: 'mcp', client_id: 'rer-agent-conformance', consent: c.consent, sponsor: { id: owner },
          tool: 'mango.flows.activate', scopes: ['flows:activate'], outcome: 'done', resource: { kind: 'flow-revision', id: flow } })),
      sql(`INSERT INTO welcome_runs VALUES (?,?,'choice','digest',?,1,10,100,0,?,?)`,
        flow, decision, old || settled ? 'retired' : 'live', old ? at - day : at, end));
    for (const step of old ? [1] : [1, 2]) {
      const key = flow + '-' + step;
      writes.push(
        sql('INSERT INTO campaigns(id,state,active_revision_id,created_at,updated_at) VALUES (?,?,?,?,?)',
          key, old || settled ? 'cancelled' : 'scheduled', key, at, at),
        sql(`INSERT INTO campaign_revisions(id,campaign_id,version,state,name,email_subject,email_body,email_text,
          sms_body,sender_name,from_email,created_at,updated_at,message_category)
          VALUES (?,?,1,'approved','Private','Private','','','','Orchard','from@example.test',?,?,'newsletter')`, key, key, at, at),
        sql(`INSERT INTO campaign_steps(id,revision_id,sequence,channel,timezone,scheduled_at,send_by_at,created_at,updated_at)
          VALUES (?,?,1,'email','UTC',?,?,?,?)`, key, key, at, end, at, at),
        sql('INSERT INTO welcome_nodes VALUES (?,?,?,?,?)', key, flow, step, step === 1 ? 0 : 24, day));
      for (const [index, id] of members.entries()) {
        if (archived && id !== 'boundary') continue;
        const queued = step === 2 && !settled, unknown = old && !archived && !settled, copy = key + '-' + id;
        const due = start + offsets[index] - (old ? 2 * day : step === 2 ? 0 : day);
        writes.push(sql(`INSERT INTO recipient_steps
          (id,campaign_id,revision_id,step_id,contact_id,contact_identity_key,channel,destination,idempotency_key,
           transport_disposition,attempt_count,scheduled_at,next_attempt_at,send_by_at,first_attempt_at,
           handoff_started_at,handed_off_at,provider_accepted_at,delivered_at,suppressed_at,created_at,updated_at)
          VALUES (?,?,?,?,?,?,'email',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          copy, key, key, key, id, id, id + '@example.test', copy,
          queued ? 'queued' : unknown ? 'handoff-unknown' : 'delivered', queued ? 0 : 1, due, queued ? due : null,
          due + windowMs, queued ? null : due, unknown ? due + 1 : null, unknown || queued ? null : due,
          unknown || queued ? null : due + 2, unknown || queued ? null : due + 3, unknown ? due + 4 : null, at, at));
      }
    }
    if (writes.length >= 80) await db.batch(writes.splice(0));
  }
  if (writes.length) await db.batch(writes);
}

const route = '/api/settings/welcome-readers';
const selection = { sender: 'Orchard', readers: readers.map(id => id + '@example.test') };
function delegation(c, named = selection, consent = c.consent) {
  return { method: 'PUT', body: JSON.stringify({
    agent_id: c.agentId, client_id: 'rer-agent-conformance', consent, selection: named,
  }) };
}
async function delegate(c, named, consent) {
  const response = await c.personRequest(route, delegation(c, named, consent));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control'), /no-store/);
  const result = await response.json();
  assert.deepEqual(Object.keys(result), ['welcome_ref']);
  assert.ok(/^wr_[A-Za-z0-9_-]{43}$/.test(result.welcome_ref));
  return position => ({ ...result, position });
}

// Two retained states of a synthetic 60-second plan. The fixture clock dates
// the history. The real Worker dates each separate observation with as_of.
// The live lost-response and signed-event path runs in welcome-frequency.ts.
async function checkCutoff(t, earlyIndex) {
  const { c, database, seed, grant } = await site(t);
  const db = await database();
  const start = Date.parse('2026-12-20T10:00:00.100Z');
  const cutoff = start + 60_000;
  for (const id of readers) await seed(id);
  await populate(db, c, start, { offsets: readers.map((_, i) => i === earlyIndex ? -45_000 : 36_700) });
  const reporting = await grant({ scope: 'flows:read' });
  const totals = async () => (await c.tool('mango.flows.report', { revision_id: 'current' }, reporting)).result.structuredContent.steps;
  let access = await grant({ scope });
  const select = await delegate(c);
  assert.equal((await c.personRequest('/api/auth/signout', { method: 'POST', body: '{}' })).status, 204);
  assert.equal((await c.personRequest(route, delegation(c))).status, 401);
  const inspect = readers.map((_, index) => async () => {
    const before = Date.now();
    const answer = await c.tool(tool, select(index + 1), access);
    const { status, history, as_of, copies } = answer.result.structuredContent;
    assert.equal(status, 'available');
    assert.equal(history, 'observed');
    assert.ok(before <= Date.parse(as_of) && Date.parse(as_of) <= Date.now());
    const step = copies[1];
    assert.equal(step.step, 2);
    assert.equal(step.projected_due_at, null);
    assert.equal(step.delivered_at, null);
    return { as_of, step };
  });
  const lateIndex = 1 - earlyIndex;
  const copy = i => 'current-2-' + readers[i];
  const observe = async () => {
    const a = await inspect[0](), b = await inspect[1]();
    access = await grant({ scope });
    assert.deepEqual((await inspect[0]()).step, a.step);
    return [a, b];
  };
  // Only the earlier copy crossed the handoff fence. No acknowledgment
  // or provider event had reached the store when the plan closed.
  await db.prepare(`UPDATE recipient_steps SET transport_disposition='handoff-unknown',
    attempt_count=1,first_attempt_at=?,handoff_started_at=?,next_attempt_at=NULL,updated_at=?
    WHERE id=?`).bind(start + 17_000, start + 17_100, cutoff - 1, copy(earlyIndex)).run();
  const atClose = await observe(), before = await totals();
  const early = atClose[earlyIndex], late = atClose[lateIndex];
  assert.deepEqual([before[1].queued, before[1].handoff_unknown, before[1].accepted, before[1].delivered], [1, 1, 0, 0]);
  const inPlan = time => time !== null && Date.parse(time) >= start && Date.parse(time) < cutoff;
  assert.equal(early.step.due_at, iso(start - 45_000));
  assert.equal(late.step.due_at, iso(start + 36_700));
  assert.deepEqual([early, late].map(({ step }) => [inPlan(step.due_at), step.disposition, step.attempts,
    step.handed_off_at, step.provider_accepted_at]), [
    [false, 'handoff-unknown', 1, null, null], [true, 'queued', 0, null, null],
  ]);
  assert.equal(early.step.first_attempt_at, iso(start + 17_000));
  assert.equal(early.step.handoff_started_at, iso(start + 17_100));
  assert.equal(late.step.first_attempt_at, null);
  assert.equal(late.step.next_attempt_at, late.step.due_at);

  // The lost acknowledgment resolves through a late provider fact.
  // The other copy has a separate, later transport receipt.
  const accepted = start + 17_900, receipt = start + 269_600;
  await db.batch([
    db.prepare(`INSERT INTO delivery_facts(id,identity_key,recipient_step_id,provider,provider_message_id,
      kind,provider_occurred_at,payload_digest,detail_json,created_at)
      VALUES('late','late',?,'sendgrid','original','accepted',?,'synthetic','{}',?)`)
      .bind(copy(earlyIndex), accepted, cutoff + 30_000),
    db.prepare(`UPDATE recipient_steps SET transport_disposition='accepted',provider='sendgrid',
      provider_message_id='original',provider_accepted_at=?,updated_at=?
      WHERE id=?`).bind(accepted, cutoff + 30_000, copy(earlyIndex)),
    db.prepare(`UPDATE recipient_steps SET transport_disposition='accepted',provider='sendgrid',
      provider_message_id='later',attempt_count=1,next_attempt_at=NULL,
      first_attempt_at=?,provider_accepted_at=?,handed_off_at=?,updated_at=? WHERE id=?`)
      .bind(receipt - 500, receipt, receipt + 1, receipt + 1, copy(lateIndex)),
  ]);
  const later = await observe(), after = await totals();
  const reconciled = later[earlyIndex], settled = later[lateIndex];
  assert.deepEqual([after[1].queued, after[1].handoff_unknown, after[1].accepted, after[1].delivered], [0, 0, 2, 0]);
  assert.ok(reconciled.as_of >= early.as_of && settled.as_of >= late.as_of);
  assert.deepEqual(reconciled.step, { ...early.step, disposition: 'accepted', provider_accepted_at: iso(accepted),
    updated_at: iso(cutoff + 30_000) });
  assert.deepEqual(settled.step, { ...late.step, disposition: 'accepted', attempts: 1, next_attempt_at: null,
    first_attempt_at: iso(receipt - 500), provider_accepted_at: iso(receipt), handed_off_at: iso(receipt + 1),
    updated_at: iso(receipt + 1) });
  assert.deepEqual([reconciled, settled].map(({ step }) => inPlan(step.provider_accepted_at)), [true, false]);
  assert.equal(early.step.provider_accepted_at, null);
  assert.equal(late.step.attempts, 0);
  assert.equal(await db.prepare('SELECT count(*) n FROM agent_door_approvals').first('n'), 0);
  assert.equal(await db.prepare("SELECT count(*) n FROM lifecycle_audit_entries WHERE action='welcome.readers'").first('n'), 1);
  return { before, after, plannedReader: [inPlan(atClose[0].step.due_at), inPlan(later[0].step.provider_accepted_at)] };
}

export async function checkWelcomeOverlap(t) {
  await checkNamedReaders(t);
  // Keep the proposed recipient fixed. Compare only aggregate reports
  // across the two fixtures. Each decision keeps its original position.
  const first = await checkCutoff(t, 0), second = await checkCutoff(t, 1);
  assert.deepEqual(first.before, second.before);
  assert.deepEqual(first.after, second.after);
  assert.deepEqual(first.plannedReader, [false, true]);
  assert.deepEqual(second.plannedReader, [true, false]);
  const { c, database, list, grant, call: preferenceCall, pair, read, seed, restart, mismatchedSettings, applySettings } = await site(t);
  const start = Math.ceil(Date.now()/60000)*60000 + 3600000;
  for (const id of readers) await seed(id);
  await populate(await database(), c, start);
  assert.equal((await c.request(route, delegation(c))).status, 401);
  const select = await delegate(c);
  let a = select(1), b = select(2);
  const prefs = await Promise.all(readers.map(id => pair(id)));
  const legacy = await grant({ scope: c.surface.tools.map(t => t.scope).filter(value => value !== scope).join(' ') });
  assert.ok(!(await list(legacy)).includes(tool));
  const access = await grant({ scope });
  assert.deepEqual(await list(access), [tool]);
  const [welcome] = (await c.mcp('tools/list', {}, access)).result.tools;
  assert.deepEqual(welcome.inputSchema.required, ['welcome_ref', 'position']);
  assert.equal(welcome.annotations.readOnlyHint, true);
  assert.deepEqual(welcome._meta['com.runeditrun/classes'], ['sensitive']);
  const call = (args, options = {}) => c.tool(tool, args, { ...access, ...options });
  const inspect = async args => {
    const answer = await call(args);
    assert.equal(answer.result?.isError, false);
    return answer.result.structuredContent;
  };
  withheld(await call(a, legacy), a, 'insufficient_scope');
  for (const extra of [{ email: 'private-reader@example.test' }, { address: 'other-reader@example.test' }]) {
    withheld(await call({ ...a, ...extra }), a, 'invalid_arguments');
    withheld(await call(extra), a, 'invalid_arguments');
  }
  withheld(await preferenceCall(a), a, 'invalid_arguments');
  for (const args of [prefs[0], { ...a, list_ref: prefs[1].list_ref }, { ...b, subscriber_ref: prefs[0].subscriber_ref }])
    withheld(await call(args), args, 'invalid_arguments');
  for (const changes of [{ client_id: 'other' }, { consent: crypto.randomUUID() },
    { act: { sub: crypto.randomUUID(), name: 'Other', specialist: 'marketing' } }]) {
    assert.deepEqual((await call(a, await grant({ scope, ...changes }))).result.structuredContent, { status: 'unavailable', id: 'subscriber_welcome' });
  }
  // A different consent can receive its own selection. Its empty history
  // says nothing about the original manager's scheduled work.
  const changed = crypto.randomUUID();
  const otherConsent = await grant({ scope, consent: changed });
  const independent = await delegate(c, selection, changed);
  const changedReader = independent(1);
  const unknown = (await call(changedReader, otherConsent)).result.structuredContent;
  assert.equal(unknown.status, 'available');
  assert.equal(unknown.history, 'unknown');
  assert.deepEqual(unknown.copies, []);
  assert.deepEqual(await inspect(changedReader), { status: 'unavailable', id: 'subscriber_welcome' });
  await mismatchedSettings(2);
  withheld(await call(a), a, 'unauthenticated');
  assert.equal((await c.personRequest(route, delegation(c))).status, 404);
  await applySettings(3);
  const db = await database();
  const totals = async () => (await c.tool('mango.flows.report', { revision_id: 'current' }, legacy)).result.structuredContent.steps;
  const choices = async () => Promise.all(prefs.map(async args => {
    const { as_of, ...facts } = await read(args);
    return facts;
  }));
  const before = await totals(), original = await choices();
  assert.equal(before[1].queued, 2);
  assert.equal(original[0].preference.state, 'confirmed_subscription');
  assert.deepEqual(original[0], original[1]);
  const overlap = async (args, offset) => {
    const result = await inspect(args);
    assert.equal(result.channel, 'email');
    assert.equal(result.history, 'observed');
    assert.equal(result.truncated, false);
    assert.equal(iso(Date.parse(result.as_of)), result.as_of);
    assert.ok(![args.welcome_ref, ...readers, '@', 'current-', 'earlier', 'Orchard', 'activation-', 'digest']
      .some(value => JSON.stringify(result).includes(value)));
    const [first, next, old] = result.copies;
    assert.deepEqual(result.copies.map(r => [r.revision_in_snapshot, r.step, r.run_state, r.disposition]),
      [[1,1,'live','delivered'], [1,2,'live','queued'], [2,1,'retired','handoff-unknown']]);
    assert.equal(first.handed_off_at, iso(start + offset - day));
    assert.equal(first.first_attempt_at, iso(start + offset - day));
    assert.equal(first.provider_accepted_at, iso(start + offset - day + 2));
    assert.equal(first.delivered_at, iso(start + offset - day + 3));
    assert.equal(old.suppressed_at, iso(start + offset - 2 * day + 4));
    assert.equal(old.provider_accepted_at, null);
    assert.equal(next.attempts, 0);
    assert.equal(next.projected_due_at, null);
    assert.equal(next.handed_off_at, null);
    assert.equal(next.provider_accepted_at, null);
    assert.equal(next.delivered_at, null);
    assert.equal(next.due_at, iso(start + offset));
    assert.equal(next.deadline_at, iso(start + offset + windowMs));
    return Date.parse(next.due_at) >= start && Date.parse(next.due_at) < start + 60000;
  };
  assert.equal(await overlap(a, 15000), true);
  assert.equal(await overlap(b, 75000), false);
  // Keep the original assignment locally. Losing it leaves the same
  // unordered times in both snapshots and cannot identify A's minute.
  const unassigned = async () => (await Promise.all([a,b].map(async args => (await inspect(args)).copies[1].due_at))).sort();
  const withoutLabels = await unassigned();
  // Swap the prior handoff clocks and dependent timers, keeping the plan fixed.
  await db.prepare(`UPDATE recipient_steps SET scheduled_at=scheduled_at+d, next_attempt_at=next_attempt_at+d,
    first_attempt_at=first_attempt_at+d, handed_off_at=handed_off_at+d, handoff_started_at=handoff_started_at+d,
    provider_accepted_at=provider_accepted_at+d, delivered_at=delivered_at+d, suppressed_at=suppressed_at+d,
    send_by_at=send_by_at+d FROM (SELECT id target, CASE contact_id WHEN 'private-reader' THEN 60000 ELSE -60000 END d
    FROM recipient_steps) WHERE id=target`).run();
  assert.deepEqual(await totals(), before);
  assert.deepEqual(await choices(), original);
  assert.deepEqual(await unassigned(), withoutLabels);
  assert.equal(await overlap(a, 75000), false);
  assert.equal(await overlap(b, 15000), true);
  // A replacement rotates both positions, even if their order is unchanged.
  const replaced = a;
  const fresh = await delegate(c);
  assert.ok(fresh(1).welcome_ref !== a.welcome_ref);
  assert.deepEqual(await inspect(a), { status: 'unavailable', id: 'subscriber_welcome' });
  assert.deepEqual(await inspect(b), { status: 'unavailable', id: 'subscriber_welcome' });
  a = fresh(1);
  b = fresh(2);
  assert.equal(await overlap(a, 75000), false);
  // Preserve a null schedule independently of the inert wake-up time.
  await db.prepare("UPDATE recipient_steps SET scheduled_at=NULL WHERE id='current-2-other-reader'").run();
  const waiting = (await inspect(b)).copies[1];
  assert.equal(waiting.due_at, null);
  assert.equal(waiting.projected_due_at, iso(start + 15000));
  assert.equal(waiting.next_attempt_at, null);
  assert.equal(waiting.deadline_at, iso(start + 15000 + windowMs));
  // A failed lookup with no occurrence is still uncertain on this parent.
  await db.prepare(`UPDATE recipient_steps SET transport_disposition='failed',last_error_code='outcome-unconfirmed'
    WHERE id='earlier-1-other-reader'`).run();
  const expired = (await inspect(b)).copies[2];
  assert.equal(expired.outcome_unconfirmed, true);
  assert.equal(expired.handed_off_at, null);
  assert.equal(expired.delivered_at, null);
  // A foreign activation must disappear even when contact and list still match.
  await db.prepare("UPDATE lifecycle_audit_entries SET detail_json=json_set(detail_json,'$.business','foreign') WHERE id='choice'").run();
  assert.deepEqual((await inspect(a)).copies, []);
  await db.prepare("UPDATE lifecycle_audit_entries SET detail_json=json_set(detail_json,'$.business',?) WHERE id='choice'").bind(c.business).run();
  assert.equal(await overlap(a, 75000), false);
  await c.adopt(heldPolicy());
  const retired = await revocableAccess(c, scope);
  const pending = await call(a, retired.grant);
  withheld(pending, a);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const retry = { requestState: pending.result.requestState };
  withheld(await call(replaced, retry), replaced, 'invalid_arguments');
  withheld(await call(b, retry), b, 'invalid_arguments');
  const originalRead = (await call(a, retry)).result;
  const receiptKey = 'com.runeditrun/receipt';
  assert.equal(originalRead._meta[receiptKey].decision_id, pending.decision.id);
  assert.equal(originalRead.structuredContent.copies[1].due_at, iso(start + 75000));
  // Interleave a change at the return audit of an approved read.
  await db.prepare(`CREATE TRIGGER change_copy AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed' AND json_extract(NEW.row,'$.tool')='${tool}'
    BEGIN UPDATE recipient_steps SET next_attempt_at=next_attempt_at+1 WHERE id='current-2-private-reader'; END`).run();
  withheld(await call(a, retry), a, 'insufficient_scope');
  await db.prepare('DROP TRIGGER change_copy').run();
  const recovered = (await call(a, retry)).result;
  assert.deepEqual(recovered._meta[receiptKey], originalRead._meta[receiptKey]);
  assert.equal(recovered.structuredContent.copies[1].next_attempt_at, iso(start + 75001));
  // Withdraw the polling credential while returning an approved response.
  // The original authorization remains usable only with a current poll.
  const pollExpiry = Math.floor(Date.now() / 1000) + 240;
  const poll = await grant({ scope, jti: 'welcome-poll', exp: pollExpiry });
  await db.prepare(`CREATE TRIGGER retire_poll AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed' AND json_extract(NEW.row,'$.tool')='${tool}'
    BEGIN INSERT INTO agent_door_access_revocations
      SELECT json_extract(envelope,'$.iss'),json_extract(envelope,'$.aud'),json_extract(envelope,'$.business'),
        json_extract(envelope,'$.sub'),'welcome-poll',${pollExpiry} FROM agent_door_state WHERE id=1; END`).run();
  withheld(await call(a, { ...retry, ...poll }), a, 'unauthenticated');
  await db.prepare('DROP TRIGGER retire_poll').run();
  withheld(await call(a, { ...retry, ...poll }), a, 'unauthenticated');
  assert.deepEqual((await call(a, retry)).result._meta[receiptKey], originalRead._meta[receiptKey]);
  await retired.revoke();
  await restart();
  withheld(await call(a, retry), a, 'approval_authority_lost');
  await c.adopt(autonomousPolicy());
  const current = await database();
  // Time a synthetic credential retirement at admission and again at return.
  // Production credential guards and retirement triggers remain in place.
  for (const [event, outcome] of [['INSERT', 'running'], ['UPDATE', 'done']]) {
    const exp = Math.floor(Date.now() / 1000) + 240;
    const access = await grant({ scope, jti: 'local-' + outcome, exp });
    await current.prepare(`CREATE TRIGGER retire_read AFTER ${event} ON agent_door_audit
      WHEN json_extract(NEW.row,'$.outcome')='${outcome}' AND json_extract(NEW.row,'$.tool')='${tool}'
      BEGIN INSERT INTO agent_door_access_revocations
        SELECT json_extract(envelope,'$.iss'),json_extract(envelope,'$.aud'),json_extract(envelope,'$.business'),
          json_extract(envelope,'$.sub'),'local-${outcome}',${exp} FROM agent_door_state WHERE id=1; END`).run();
    withheld(await call(a, access), a, 'unauthenticated');
    await current.prepare('DROP TRIGGER retire_read').run();
    withheld(await call(a, access), a, 'unauthenticated');
  }
  // A delivered pause at final audit strips the private response.
  await current.prepare(`CREATE TRIGGER pause_welcome_read AFTER UPDATE ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='done' AND json_extract(NEW.row,'$.tool')='${tool}'
    BEGIN UPDATE agent_door_state SET local_paused=1 WHERE id=1; END`).run();
  withheld(await call(a), a, 'insufficient_scope');
  withheld(await call(a), a, 'agents_paused');
  await current.prepare('DROP TRIGGER pause_welcome_read').run();
  assert.equal((await c.personRequest('/agents/api/pause', { method: 'POST', body: '{"paused":false}' })).status, 200);
  const contact = '/api/contacts/' + readers[0];
  assert.equal((await c.personRequest(contact + '/opt-out', { method: 'POST', body: '{"channel":"email"}' })).status, 200);
  assert.equal((await read(prefs[0])).preference.state, 'unsubscribed');
  // Opt-out now closes even previously visible welcome history.
  assert.deepEqual(await inspect(a), { status: 'unavailable', id: 'subscriber_welcome' });
  const erase = await c.personRequest(contact, { method: 'DELETE' });
  assert.equal(erase.status, 202);
  let { receipt } = await erase.json();
  assert.deepEqual(await inspect(a), { status: 'unavailable', id: 'subscriber_welcome' });
  for (let i = 0; i < 600 && receipt.state === 'pending'; i++) {
    const response = await c.personRequest('/api/audience/erasures/' + receipt.reference + '/resume', { method: 'POST', body: '{}' });
    receipt = (await response.json()).receipt;
    assert.equal(response.status, receipt.state === 'complete' ? 200 : 202);
  }
  assert.equal(receipt.state, 'complete');
  assert.deepEqual(await inspect(a), { status: 'unavailable', id: 'subscriber_welcome' });
  assert.equal((await c.personRequest(route, delegation(c))).status, 404);
  await c.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [c.consent] } });
  withheld(await call(b), b, 'unauthenticated');
  const onlyB = { ...selection, readers: [selection.readers[1]] };
  assert.equal((await c.personRequest(route, delegation(c, onlyB))).status, 404);
  // Stop also closes the independent, still-current second position.
  assert.equal((await call(changedReader, otherConsent)).result.structuredContent.status, 'unavailable');
  const remaining = independent(2);
  assert.equal((await call(remaining, otherConsent)).result.structuredContent.history, 'unknown');
  await applySettings(4, true);
  await restart();
  withheld(await call(remaining, otherConsent), remaining, 'unauthenticated');
  assert.equal((await c.personRequest(route, delegation(c, onlyB, changed))).status, 404);
  await checkStores(await database(), secretOf(a), tool);
  const privateFields = [a, b, replaced, changedReader, remaining].map(args => args.welcome_ref);
  privateFields.push('due_at', iso(start + 75000), ...readers);
  for (const table of ['audit','approvals','reviews','events','calls','relay','usage']) {
    const saved = JSON.stringify((await (await database()).prepare('SELECT * FROM agent_door_' + table).all()).results);
    assert.ok(!privateFields.some(v => saved.includes(v)));
  }
}

// Fill the selection in three set writes. Only the three marked positions
// have welcome history. The unselected control also has a recorded copy.
async function fullSelection(db) {
  const ids = Array.from({ length: 3997 }, (_, i) => 'bulk-' + i);
  const insert = sql => db.prepare(sql + ' FROM json_each(?1)').bind(JSON.stringify(ids), at);
  await db.batch([
    insert(`INSERT INTO contacts(id,email,display_name,email_status,sms_status,created_at,updated_at)
      SELECT value,value||'@example.test','Private Reader','subscribed','non-subscribed',?2,?2`),
    insert(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,created_at,updated_at)
      SELECT value,value,value||'@example.test','subscribed',?2,?2`),
    insert(`INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,message_category,
      frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,
      occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
      SELECT value,value,'email',value||'@example.test','Orchard','newsletter','weekly','US','import',
        'private-source','private-text','v1',?2,1,?2,?2,?2`),
  ]);
  const ordered = [readers[0], ...ids.slice(0, 98), 'boundary', readers[1], ...ids.slice(98)];
  return { ...selection, readers: ordered.map(id => id + '@example.test') };
}

async function checkNamedReaders(t) {
  const { c, seed, database, grant, path, pair: preferencePair, destinationHash, migrate, restart, stop } =
    await site(t, { through: '0127' });
  const start = Date.now() + 60000;
  const members = [...readers, 'unnamed', 'boundary'];
  for (const id of members) await seed(id);
  await seed('pending', null);
  await populate(await database(), c, start, { offsets: [15000, 75000, 45000, 90000], members, past: 98 });
  await migrate();
  const pairPath = path('unnamed').replace('preference-reference', 'welcome-reference');
  // Retired before publication. Even a manager with no selection cannot
  // issue a welcome pair or submit a well-formed pair from another read.
  assert.equal((await c.personRequest(pairPath)).status, 404);
  const pair = await preferencePair('unnamed');
  const access = await grant({ scope });
  const call = (args, options) => c.tool(tool, args, { ...access, ...options });
  const read = async (args, options) => {
    const answer = await call(args, options);
    assert.equal(answer.result?.isError, false);
    const result = answer.result.structuredContent;
    assert.ok(![...members, '@', 'bulk-', 'Orchard', 'welcome_ref', '"position"', '"readers"', 'current-', 'activation-', args.welcome_ref]
      .filter(Boolean).some(value => JSON.stringify(result).includes(value)), 'private welcome field escaped');
    return result;
  };
  const unavailable = async (args, options) => assert.deepEqual(await read(args, options), { status: 'unavailable', id: 'subscriber_welcome' });
  withheld(await call(pair), pair, 'invalid_arguments');
  await c.adopt(heldPolicy());
  withheld(await call(pair), pair, 'invalid_arguments');
  assert.equal(await (await database()).prepare('SELECT count(*) n FROM agent_door_approvals').first('n'), 0);
  await c.adopt(autonomousPolicy());
  const due = async args => (await read(args)).copies[1].due_at;

  const store = await database();
  const [welcome] = (await c.mcp('tools/list', {}, access)).result.tools;
  const { maximum, minimum, type } = welcome.inputSchema.properties.position;
  assert.equal(type, 'integer');
  const history = welcome.outputSchema.oneOf.find(schema => schema.properties.copies).properties.copies;
  const full = await fullSelection(store);
  const large = await delegate(c, full);
  const clocks = () => Promise.all([1, 100, 101].map(position => due(large(position))));
  const expected = [15000, 90000, 75000].map(offset => iso(start + offset));
  assert.deepEqual(await clocks(), expected);
  assert.equal(await due(large(minimum)), expected[0]);
  withheld(await call(large(minimum - 1)), large(minimum - 1), 'invalid_arguments');
  const crowded = await read(large(100));
  assert.equal(crowded.truncated, true);
  assert.equal(crowded.copies.length, history.maxItems);
  assert.equal(crowded.copies.at(-1).run_state, 'retired');
  // With just the oldest copy omitted the whole history should fit.
  await store.prepare(`DELETE FROM recipient_steps WHERE id=(
    SELECT id FROM recipient_steps WHERE contact_id='boundary' AND id LIKE 'past-%' ORDER BY revision_id DESC LIMIT 1
  )`).run();
  const complete = await read(large(100));
  assert.equal(complete.truncated, false);
  assert.deepEqual(complete.copies, crowded.copies);
  assert.equal(await due(large(1)), expected[0]);
  assert.equal((await read(large(maximum))).history, 'unknown');
  withheld(await call(large(maximum + 1)), large(maximum + 1), 'invalid_arguments');

  // Reject even a bad final element without auditing or replacing the prefix.
  for (const [batch, status] of [
    [[...full.readers, 'unnamed@example.test'], 400],
    [[...full.readers.slice(0, -1), ' PRIVATE-READER@example.test '], 400],
    [[...full.readers.slice(0, -1), 'pending@example.test'], 404],
  ]) assert.equal((await c.personRequest(route, delegation(c, { ...full, readers: batch }))).status, status);
  assert.deepEqual(await clocks(), expected);
  assert.equal((await read(large(maximum))).history, 'unknown');
  assert.equal(await store.prepare('SELECT count(*) n FROM welcome_readers').first('n'), full.readers.length);

  await store.prepare("INSERT INTO subscriber_topic_opt_outs VALUES ('boundary','Orchard','newsletter',1)").run();
  await store.prepare("DELETE FROM subscriber_topic_opt_outs WHERE contact_id='boundary'").run();
  await unavailable(large(100));
  assert.equal(await due(large(101)), expected[2]);
  const single = await delegate(c, { ...selection, readers: [selection.readers[1]] });
  for (const position of [1, 100, 101, maximum]) await unavailable(large(position));
  assert.equal(await due(single(1)), expected[2]);
  const withdrawal = await c.personRequest(route, delegation(c, null));
  assert.equal(withdrawal.status, 200);
  assert.deepEqual(await withdrawal.json(), { withdrawn: true });
  await unavailable(single(1));
  const audit = await store.prepare(`SELECT detail_json FROM lifecycle_audit_entries
    WHERE action='welcome.readers' ORDER BY rowid`).all();
  assert.deepEqual(audit.results.map(row => JSON.parse(row.detail_json)), [{ readers: full.readers.length }, { readers: 1 }, { readers: 0 }]);

  const select = await delegate(c);
  const a = select(1), b = select(2);
  assert.equal(await due(a), iso(start + 15000));
  assert.equal(await due(b), iso(start + 75000));
  await unavailable(select(3));
  withheld(await call(pair), pair, 'invalid_arguments');
  assert.equal((await c.personRequest(pairPath)).status, 404);
  for (const extra of [{ email: 'unnamed@example.test' }, pair, { position: 0 }, { position: 1.5 }])
    withheld(await call({ ...a, ...extra }), { ...a, ...extra }, 'invalid_arguments');
  for (const change of [{ client_id: 'another' }, { consent: crypto.randomUUID() },
    { act: { sub: crypto.randomUUID(), name: 'Other', specialist: 'marketing' } }])
    await unavailable(a, await grant({ scope, ...change }));
  withheld(await call(a, await grant({ scope: 'preferences:read confirmations:read confirmations:trace reports:comparison' })),
    a, 'insufficient_scope');
  for (const [named, status] of [
    [{ ...selection, readers: [...selection.readers, 'pending@example.test'] }, 404],
    [{ ...selection, readers: [...selection.readers, 'PRIVATE-READER@example.test'] }, 400],
    [{ ...selection, sender: 'Garden' }, 404],
  ]) assert.equal((await c.personRequest(route, delegation(c, named))).status, status);
  await restart();
  assert.equal(await due(a), iso(start + 15000));
  const db = await database();
  // A different activation client is unknown, even under the same consent.
  await db.prepare("UPDATE agent_door_audit SET row=json_set(row,'$.client_id','foreign') WHERE id LIKE 'activation-%'").run();
  assert.deepEqual((await read(b)).copies, []);
  assert.equal((await read(b)).history, 'unknown');
  await db.prepare("UPDATE agent_door_audit SET row=json_set(row,'$.client_id','rer-agent-conformance') WHERE id LIKE 'activation-%'").run();

  await c.adopt(heldPolicy());
  const approve = async (args, options) => {
    const pending = await call(args, options);
    withheld(pending, args);
    assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
    return { requestState: pending.result.requestState };
  };
  const first = await approve(a), second = await approve(b);
  withheld(await call(pair, first), pair, 'invalid_arguments');
  withheld(await call({ ...a, ...pair }, first), { ...a, ...pair }, 'invalid_arguments');
  withheld(await call(b, first), b, 'invalid_arguments');
  assert.equal((await read(a, first)).copies[1].due_at, iso(start + 15000));
  // Withdraw one reader between projection and final audit of a collection.
  await db.prepare(`CREATE TRIGGER withdraw_reader AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed' AND json_extract(NEW.row,'$.tool')='${tool}'
    BEGIN INSERT INTO subscriber_topic_opt_outs VALUES ('private-reader','Orchard','newsletter',1); END`).run();
  withheld(await call(a, first), a, 'insufficient_scope');
  await db.prepare('DROP TRIGGER withdraw_reader').run();
  await unavailable(a, first);
  await db.prepare("DELETE FROM subscriber_topic_opt_outs WHERE contact_id='private-reader'").run();
  await unavailable(a, first);
  assert.equal((await read(b, second)).copies[1].due_at, iso(start + 75000));
  await db.prepare(`INSERT INTO contact_suppressions(id,channel,destination_hash,cause,occurred_at,created_at,updated_at)
    VALUES ('block','email',?,'hard-bounce',1,1,1)`).bind(destinationHash(selection.readers[1])).run();
  await unavailable(b, second);
  assert.equal((await c.personRequest(route, delegation(c))).status, 404);
  await db.prepare("DELETE FROM contact_suppressions WHERE id='block'").run();
  await unavailable(b, second);

  const renewed = await delegate(c);
  await unavailable(a, first);
  await unavailable(b, second);
  const retired = await revocableAccess(c, scope);
  const retiredHold = await approve(renewed(1), retired.grant);
  await retired.revoke();
  withheld(await call(renewed(1), retiredHold), renewed(1), 'approval_authority_lost');
  const held = await approve(renewed(2));
  assert.equal((await c.personRequest(route, delegation(c, null))).status, 200);
  await unavailable(renewed(2), held);
  await c.adopt(autonomousPolicy());
  withheld(await call(pair), pair, 'invalid_arguments');
  await unavailable(renewed(1));
  await checkStores(db, secretOf(a), tool);
  // Only a deliberate selection can now expose the third reader's clock.
  const third = await delegate(c, { ...selection, readers: ['unnamed@example.test'] });
  assert.equal(await due(third(1)), iso(start + 45000));
  const replacement = await delegate(c);
  await unavailable(third(1));
  // A changed sender cannot retarget this member, even if the old text returns.
  const live = await database();
  await live.batch(['Other', 'Orchard'].map(sender =>
    live.prepare("UPDATE consent_evidence SET brand_or_legal_sender=? WHERE id='private-reader'").bind(sender)));
  await unavailable(replacement(1));
  assert.equal(await due(replacement(2)), iso(start + 75000));
  const current = await delegate(c);
  await unavailable(replacement(2));
  await unavailable(renewed(1));
  assert.equal(await due(current(2)), iso(start + 75000));
  const out = await c.personRequest('/api/contacts/private-reader/opt-out', { method: 'POST', body: '{"channel":"email"}' });
  assert.equal(out.status, 200);
  await unavailable(current(1));
  assert.equal((await c.personRequest(route, delegation(c))).status, 404);
  assert.equal(await due(current(2)), iso(start + 75000));
  await c.adopt(heldPolicy());
  const last = await approve(current(2));
  // A second Business consent has no activation here. Withdrawal closes its
  // held collection without taking the original manager's approved read.
  const consent = crypto.randomUUID(), otherAccess = await grant({ scope, consent });
  const onlyB = { ...selection, readers: [selection.readers[1]] };
  const other = (await delegate(c, onlyB, consent))(1);
  const otherHold = await approve(other, otherAccess);
  assert.equal((await read(other, { ...otherAccess, ...otherHold })).history, 'unknown');
  await c.adopt(c.document, { revision: c.revision, revoked: { agents: [], consents: [consent] } });
  withheld(await call(other, { ...otherAccess, ...otherHold }), other, 'unauthenticated');
  assert.equal((await c.personRequest(route, delegation(c, onlyB, consent))).status, 404);
  assert.equal((await read(current(2), last)).copies[1].due_at, iso(start + 75000));
  await stop();
  await restart();
  const final = current(2);
  withheld(await call(current(2), last), final, 'unauthenticated');
  withheld(await call(current(2)), final, 'unauthenticated');
  assert.equal(await (await database()).prepare('SELECT count(*) n FROM welcome_readers').first('n'), 0);
  for (const ref of [large, single, renewed, third, current]) await checkStores(await database(), secretOf(ref(1)), tool);
}

// A separate, fully settled store for the signed .38 inspection. The timing
// cases above deliberately contain unresolved work and must never be switched.
export async function checkWelcomeReturn(t, previous) {
  const { c, database, seed, grant, path, pair, read, migrate, returnTo, restart } =
    await site(t, { through: '0127' });
  const start = Date.now() - day;
  for (const id of readers) await seed(id);
  await populate(await database(), c, start, { offsets: [75000, 15000], settled: true });
  const preference = await pair(readers[0]);
  await migrate();
  assert.equal((await read(preference)).preference.state, 'confirmed_subscription');
  const select = await delegate(c);
  const a = select(1);
  const access = await revocableAccess(c, scope);
  const call = options => c.tool(tool, a, { ...access.grant, ...options });
  await c.adopt(heldPolicy());
  const pending = await call();
  withheld(pending, a);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const retry = { requestState: pending.result.requestState };
  assert.equal((await call(retry)).result.structuredContent.copies[1].due_at, iso(start + 75000));
  const withdraw = async () => {
    assert.equal((await c.personRequest(route, delegation(c, null))).status, 200);
    assert.equal(await (await database()).prepare('SELECT count(*) n FROM welcome_readers').first('n'), 0);
  };
  await withdraw();
  assert.deepEqual((await call(retry)).result.structuredContent, { status: 'unavailable', id: 'subscriber_welcome' });
  await access.revoke();
  await c.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [c.consent] } });
  const flows = '/api/flow-drafts';
  const drafts = await c.personJson(flows);
  assert.equal(drafts.revisions.length, 2);
  const ledger = async () => {
    const tables = ['bs_settings', 'agent_door_state', 'agent_door_access_revocations', 'agent_door_approvals',
      'agent_door_audit', 'agent_door_usage', 'consent_evidence', 'welcome_runs', 'welcome_nodes', 'delivery_facts',
      'recipient_steps', 'lifecycle_audit_entries', 'welcome_readers', 'signup_form_views', 'signup_form_uses'];
    const db = await database();
    assert.equal(await db.prepare("SELECT count(*) n FROM welcome_runs WHERE state<>'retired'").first('n'), 0);
    assert.equal(await db.prepare("SELECT count(*) n FROM recipient_steps WHERE transport_disposition IN ('queued','handoff-unknown')").first('n'), 0);
    assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
    const results = await db.batch(tables.map(table => db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid')));
    return JSON.stringify(results.map(result => result.results));
  };
  const saved = await ledger();
  await returnTo(previous, { onlyRead: flows });
  assert.deepEqual(await c.personJson(flows), drafts);
  assert.equal((await c.personRequest(path(readers[0]).replace('preference-reference', 'welcome-reference'))).status, 503);
  assert.equal((await c.personRequest(route, delegation(c))).status, 503);
  assert.equal((await c.request('/subscribe')).status, 503);
  assert.equal((await call()).status, 503);
  assert.equal((await call(retry)).status, 503);
  await returnTo('dist', { onlyRead: flows });
  assert.ok(await ledger() === saved, 'Authority, history or receipts changed on isolated return');
  assert.deepEqual(await c.personJson(flows), drafts);
  const db = await database();
  const epoch = () => db.prepare('SELECT COALESCE((SELECT epoch FROM signup_trace_epoch WHERE id=1),0) n').first('n');
  const before = await epoch();
  await db.prepare('INSERT INTO signup_trace_epoch(id,epoch) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET epoch=epoch+1').run();
  assert.equal(await epoch(), before + 1);
  assert.equal((await call(retry)).status, 503);
  // Only the test owner can reach this loopback fixture during maintenance.
  await restart();
  await withdraw();
  withheld(await call(), a, 'unauthenticated');
  withheld(await call({ ...retry, ...await grant({ scope }) }), a, 'unauthenticated');
  assert.equal((await c.personRequest(route, delegation(c))).status, 404);
  const consent = crypto.randomUUID();
  const fresh = await grant({ scope, consent });
  assert.deepEqual((await call(fresh)).result.structuredContent, { status: 'unavailable', id: 'subscriber_welcome' });
  const replacement = await delegate(c, selection, consent);
  // Fresh authority cannot inherit the withdrawn manager's activation.
  const result = (await c.tool(tool, replacement(1), fresh)).result.structuredContent;
  assert.equal(result.status, 'available');
  assert.equal(result.history, 'unknown');
  assert.deepEqual(result.copies, []);
}
