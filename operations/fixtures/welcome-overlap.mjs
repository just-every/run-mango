import assert from 'node:assert/strict';
import { autonomousPolicy, heldPolicy } from '../../src/vendor/base/agent-door/conformance/crypto.mjs';
import { revocableAccess } from './agent-queues.mjs';
import { checkStores, site, withheld } from './preferences.mjs';

const tool = 'mango.subscribers.welcome', scope = 'welcome:read';
const readers = ['private-reader', 'other-reader'];
const iso = ms => new Date(ms).toISOString();
const day = 86400000, windowMs = 6 * 3600000;

// Populated history only. Neither activate a series nor run the scheduler.
async function populate(db, c, start, offsets = [15_000, 75_000], members = readers) {
  const at = start - day - 60_000, end = at + 30 * day;
  const owner = await db.prepare('SELECT sponsor FROM agent_door_agents WHERE id=?').bind(c.agentId).first('sponsor');
  const sql = (query, ...args) => db.prepare(query).bind(...args);
  const writes = [
    sql("UPDATE consent_evidence SET message_category='newsletter' WHERE brand_or_legal_sender='Orchard'"),
    sql(`INSERT INTO lifecycle_audit_entries VALUES
      ('choice','choice','setting','welcome','welcome.delegation','operator',?,?,?,?)`,
      owner, JSON.stringify({ business: c.business }), at, at),
  ];
  for (const flow of ['earlier', 'current']) {
    const old = flow === 'earlier', decision = 'activation-' + flow;
    writes.push(
      sql('INSERT INTO flow_draft_revisions VALUES (?,?,?,?,?)', flow, flow, '{}', owner, at),
      sql(`INSERT INTO agent_door_audit(id,at,agent,classes,row) VALUES (?,?,?,'[]',?)`,
        decision, iso(at), c.agentId, JSON.stringify({ door: 'mcp', client_id: 'rer-agent-conformance', consent: c.consent, sponsor: { id: owner },
          tool: 'mango.flows.activate', scopes: ['flows:activate'], outcome: 'done', resource: { kind: 'flow-revision', id: flow } })),
      sql(`INSERT INTO welcome_runs VALUES (?,?,'choice','digest',?,1,10,100,0,?,?)`,
        flow, decision, old ? 'retired' : 'live', old ? at - day : at, end));
    for (const step of old ? [1] : [1, 2]) {
      const key = flow + '-' + step;
      writes.push(
        sql('INSERT INTO campaigns(id,state,active_revision_id,created_at,updated_at) VALUES (?,?,?,?,?)',
          key, old ? 'cancelled' : 'scheduled', key, at, at),
        sql(`INSERT INTO campaign_revisions(id,campaign_id,version,state,name,email_subject,email_body,email_text,
          sms_body,sender_name,from_email,created_at,updated_at,message_category)
          VALUES (?,?,1,'approved','Private','Private','','','','Orchard','from@example.test',?,?,'newsletter')`, key, key, at, at),
        sql(`INSERT INTO campaign_steps(id,revision_id,sequence,channel,timezone,scheduled_at,send_by_at,created_at,updated_at)
          VALUES (?,?,1,'email','UTC',?,?,?,?)`, key, key, at, end, at, at),
        sql('INSERT INTO welcome_nodes VALUES (?,?,?,?,?)', key, flow, step, step === 1 ? 0 : 24, day));
      for (const [index, id] of members.entries()) {
        const queued = step === 2, copy = key + '-' + id;
        const due = start + offsets[index] - (old ? 2 * day : queued ? 0 : day);
        writes.push(sql(`INSERT INTO recipient_steps
          (id,campaign_id,revision_id,step_id,contact_id,contact_identity_key,channel,destination,idempotency_key,
           transport_disposition,attempt_count,scheduled_at,next_attempt_at,send_by_at,first_attempt_at,
           handoff_started_at,handed_off_at,provider_accepted_at,delivered_at,suppressed_at,created_at,updated_at)
          VALUES (?,?,?,?,?,?,'email',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          copy, key, key, key, id, id, id + '@example.test', copy,
          queued ? 'queued' : old ? 'handoff-unknown' : 'delivered', queued ? 0 : 1, due, queued ? due : null,
          due + windowMs, queued ? null : due, old ? due + 1 : null, old || queued ? null : due,
          old || queued ? null : due + 2, old || queued ? null : due + 3, old ? due + 4 : null, at, at));
      }
    }
  }
  await db.batch(writes);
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
  await populate(db, c, start, readers.map((_, i) => i === earlyIndex ? -45_000 : 36_700));
  const reporting = await grant({ scope: 'flows:read' });
  const totals = async () => (await c.tool('mango.flows.report', { revision_id: 'current' }, reporting)).result.structuredContent.steps;
  const access = await grant({ scope });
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
  const observe = async () => Promise.all(inspect.map(read => read()));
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

export async function checkWelcomeOverlap(t, previous) {
  await checkNamedReaders(t, previous);
  // Keep the proposed recipient fixed. Compare only aggregate reports
  // across the two fixtures. Each decision keeps its original position.
  const first = await checkCutoff(t, 0), second = await checkCutoff(t, 1);
  assert.deepEqual(first.before, second.before);
  assert.deepEqual(first.after, second.after);
  assert.deepEqual(first.plannedReader, [false, true]);
  assert.deepEqual(second.plannedReader, [true, false]);
  const { c, database, list, grant, path, pair, read, add, restart, returnTo, mismatchedSettings, applySettings } = await site(t);
  const start = Math.ceil(Date.now()/60000)*60000 + 3600000;
  for (const id of readers) await add(id);
  await populate(await database(), c, start);
  const issue = id => path(id).replace('preference-reference', 'welcome-reference');
  const refs = async (id, consent = c.consent) => {
    const issued = Date.now();
    const response = await c.personRequest(issue(id).replace(c.consent, consent));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const { list_ref, subscriber_ref, expires_at } = await response.json();
    assert.ok(Date.parse(expires_at) >= issued + day && Date.parse(expires_at) <= Date.now() + day);
    return { list_ref, subscriber_ref };
  };
  assert.equal((await c.request(issue(readers[0]))).status, 401);
  assert.equal((await c.personRequest(issue(readers[0]).replace('/private-reader/', '/other-reader/'))).status, 404);
  const [a, b] = await Promise.all(readers.map(id => refs(id)));
  const prefs = await Promise.all(readers.map(id => pair(id)));
  const legacy = await grant({ scope: c.surface.tools.map(t => t.scope).filter(value => value !== scope).join(' ') });
  assert.ok(!(await list(legacy)).includes(tool));
  const access = await grant({ scope });
  assert.deepEqual(await list(access), [tool]);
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
  assert.deepEqual(await read(a), { status: 'unavailable' });
  for (const args of [prefs[0], { ...a, list_ref: b.list_ref }]) assert.deepEqual(await inspect(args), { status: 'unavailable' });
  for (const changes of [{ client_id: 'other' }, { consent: crypto.randomUUID() },
    { act: { sub: crypto.randomUUID(), name: 'Other', specialist: 'marketing' } }]) {
    assert.deepEqual((await call(a, await grant({ scope, ...changes }))).result.structuredContent, { status: 'unavailable' });
  }
  // A different consent can receive a valid pair. Its empty history
  // says nothing about the original manager's scheduled work.
  const changed = crypto.randomUUID();
  const otherConsent = await grant({ scope, consent: changed });
  const changedPair = await refs(readers[0], changed);
  const unknown = (await call(changedPair, otherConsent)).result.structuredContent;
  assert.equal(unknown.status, 'available');
  assert.equal(unknown.history, 'unknown');
  assert.deepEqual(unknown.copies, []);
  assert.deepEqual(await inspect(changedPair), { status: 'unavailable' });
  await mismatchedSettings(2);
  withheld(await call(a), a, 'unauthenticated');
  assert.equal((await c.personRequest(issue(readers[0]))).status, 404);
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
    assert.ok(![...Object.values(args), ...readers, '@', 'current-', 'earlier', 'Orchard', 'activation-', 'digest']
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
  const fresh = await refs(readers[0]);
  assert.ok(fresh.list_ref !== a.list_ref && fresh.subscriber_ref !== a.subscriber_ref);
  assert.deepEqual(await inspect({ ...fresh, list_ref: a.list_ref }), { status: 'unavailable' });
  assert.equal(await overlap(fresh, 75000), false);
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
  withheld(await call(fresh, retry), fresh, 'invalid_arguments');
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
  if (previous) {
    const rows = async () => (await (await database()).prepare('SELECT * FROM recipient_steps ORDER BY id').all()).results;
    const retained = await rows();
    const ledger = async () => {
      const tables = ['bs_settings', 'agent_door_state', 'agent_door_access_revocations', 'agent_door_approvals',
        'agent_door_audit', 'agent_door_usage', 'consent_evidence', 'welcome_runs', 'welcome_nodes', 'delivery_facts'];
      const d1 = await database();
      const results = await d1.batch(tables.map(table => d1.prepare('SELECT * FROM ' + table + ' ORDER BY rowid')));
      return JSON.stringify(results.map(result => result.results));
    };
    const saved = await ledger();
    const flows = '/api/flow-drafts';
    const drafts = await c.personJson(flows);
    assert.equal(drafts.revisions.length, 2);
    await returnTo(previous, { onlyRead: flows });
    assert.deepEqual(await c.personJson(flows), drafts);
    assert.equal((await c.personRequest(issue(readers[0]))).status, 503);
    assert.equal((await call(a)).status, 503);
    await restart();
    assert.deepEqual(await rows(), retained);
    assert.ok(await ledger() === saved, 'Authority, history or receipts changed on isolated return');
    assert.deepEqual(await c.personJson(flows), drafts);
    withheld(await call(a, retired.grant), a, 'unauthenticated');
    assert.equal(await overlap(await refs(readers[0]), 75000), false);
  }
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
  assert.deepEqual(await inspect(a), { status: 'unavailable' });
  const erase = await c.personRequest(contact, { method: 'DELETE' });
  assert.equal(erase.status, 202);
  let { receipt } = await erase.json();
  assert.deepEqual(await inspect(a), { status: 'unavailable' });
  for (let i = 0; i < 600 && receipt.state === 'pending'; i++) {
    const response = await c.personRequest('/api/audience/erasures/' + receipt.reference + '/resume', { method: 'POST', body: '{}' });
    receipt = (await response.json()).receipt;
    assert.equal(response.status, receipt.state === 'complete' ? 200 : 202);
  }
  assert.equal(receipt.state, 'complete');
  assert.deepEqual(await inspect(fresh), { status: 'unavailable' });
  assert.equal((await c.personRequest(issue(readers[0]))).status, 404);
  await c.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [c.consent] } });
  withheld(await call(b), b, 'unauthenticated');
  assert.equal((await c.personRequest(issue(readers[1]))).status, 404);
  // Stop also closes the independently issued, still-current pair.
  assert.equal((await call(changedPair, otherConsent)).result.structuredContent.status, 'unavailable');
  const remaining = await refs(readers[1], changed);
  assert.equal((await call(remaining, otherConsent)).result.structuredContent.history, 'unknown');
  await applySettings(4, true);
  await restart();
  withheld(await call(remaining, otherConsent), remaining, 'unauthenticated');
  assert.equal((await c.personRequest(issue(readers[1]).replace(c.consent, changed))).status, 404);
  await checkStores(await database(), a, tool);
  const privateFields = [a, b, fresh, changedPair, remaining].flatMap(args => Object.values(args));
  privateFields.push('due_at', iso(start + 75000), ...readers);
  for (const table of ['audit','approvals','reviews','events','calls','relay','usage']) {
    const saved = JSON.stringify((await (await database()).prepare('SELECT * FROM agent_door_' + table).all()).results);
    assert.ok(!privateFields.some(v => saved.includes(v)));
  }
}

async function checkNamedReaders(t, previous) {
  const { c, seed, database, grant, path, destinationHash, migrate, returnTo, restart, stop } =
    await site(t, { through: '0130' });
  const start = Date.now() + 60000;
  const members = [...readers, 'unnamed'];
  for (const id of members) await seed(id);
  await seed('pending', null);
  await populate(await database(), c, start, [15000, 75000, 45000], members);
  await migrate();
  const pairPath = path('unnamed').replace('preference-reference', 'welcome-reference');
  const { list_ref, subscriber_ref } = await c.personJson(pairPath);
  const pair = { list_ref, subscriber_ref };
  const access = await grant({ scope });
  const call = (args, options) => c.tool(tool, args, { ...access, ...options });
  const read = async (args, options) => {
    const answer = await call(args, options);
    assert.equal(answer.result?.isError, false);
    const result = answer.result.structuredContent;
    assert.ok(![...members, '@', 'Orchard', 'welcome_ref', '"position"', 'current-', 'activation-', args.welcome_ref]
      .filter(Boolean).some(value => JSON.stringify(result).includes(value)), 'private welcome field escaped');
    return result;
  };
  const unavailable = async (args, options) => assert.deepEqual(await read(args, options), { status: 'unavailable' });
  assert.equal((await read(pair)).copies[1].due_at, iso(start + 45000));
  const select = await delegate(c);
  const a = select(1), b = select(2), secret = { welcome_ref: a.welcome_ref };
  const due = async args => (await read(args)).copies[1].due_at;
  assert.equal(await due(a), iso(start + 15000));
  assert.equal(await due(b), iso(start + 75000));
  await unavailable(select(3));
  await unavailable(pair);
  assert.equal((await c.personRequest(pairPath)).status, 404);
  for (const extra of [{ email: 'unnamed@example.test' }, pair, { position: 0 }, { position: 1.5 }])
    withheld(await call({ ...a, ...extra }), secret, 'invalid_arguments');
  for (const change of [{ client_id: 'another' }, { consent: crypto.randomUUID() },
    { act: { sub: crypto.randomUUID(), name: 'Other', specialist: 'marketing' } }])
    await unavailable(a, await grant({ scope, ...change }));
  withheld(await call(a, await grant({ scope: 'preferences:read confirmations:read confirmations:trace reports:comparison' })),
    secret, 'insufficient_scope');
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
    withheld(pending, { welcome_ref: args.welcome_ref });
    assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
    return { requestState: pending.result.requestState };
  };
  const first = await approve(a), second = await approve(b);
  withheld(await call(b, first), secret, 'invalid_arguments');
  assert.equal((await read(a, first)).copies[1].due_at, iso(start + 15000));
  // Withdraw one reader between projection and final audit of a collection.
  await db.prepare(`CREATE TRIGGER withdraw_reader AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed' AND json_extract(NEW.row,'$.tool')='${tool}'
    BEGIN INSERT INTO subscriber_topic_opt_outs VALUES ('private-reader','Orchard','newsletter',1); END`).run();
  withheld(await call(a, first), secret, 'insufficient_scope');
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
  withheld(await call(renewed(1), retiredHold), { welcome_ref: renewed(1).welcome_ref }, 'approval_authority_lost');
  const held = await approve(renewed(2));
  assert.equal((await c.personRequest(route, delegation(c, null))).status, 200);
  await unavailable(renewed(2), held);
  await c.adopt(autonomousPolicy());
  await unavailable(pair);
  await unavailable(renewed(1));
  await checkStores(db, secret, tool);
  if (previous) {
    await returnTo(previous, { onlyRead: '/api/flow-drafts' });
    assert.equal((await c.personRequest(route, delegation(c))).status, 503);
    assert.equal((await call(renewed(1))).status, 503);
    await restart();
    await unavailable(renewed(1));
    await unavailable(pair);
  }
  const replacement = await delegate(c);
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
  withheld(await call(other, { ...otherAccess, ...otherHold }), { welcome_ref: other.welcome_ref }, 'unauthenticated');
  assert.equal((await c.personRequest(route, delegation(c, onlyB, consent))).status, 404);
  assert.equal((await read(current(2), last)).copies[1].due_at, iso(start + 75000));
  await stop();
  await restart();
  const final = { welcome_ref: current(2).welcome_ref };
  withheld(await call(current(2), last), final, 'unauthenticated');
  withheld(await call(current(2)), final, 'unauthenticated');
  assert.equal(await (await database()).prepare('SELECT count(*) n FROM welcome_readers').first('n'), 0);
  for (const ref of [renewed, current]) await checkStores(await database(), { welcome_ref: ref(1).welcome_ref }, tool);
}
