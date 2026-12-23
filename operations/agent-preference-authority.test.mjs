import assert from 'node:assert/strict';
import { test } from 'node:test';
import signupChallenge from '../tests/agent-challenge.mjs';
import { accessToken, autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs';
import { at, checkStores, name, privateFree, scope, site, withheld } from './fixtures/preferences.mjs';

const receipt = 'com.runeditrun/receipt';

test('a held read keeps no reference or outcome, and a lost reply never replays stale evidence', async t => {
  const { c, add, database, restart, pair, call, grant, destinationHash, stop } = await site(t);
  const id = 'private-reader', args = await add(id);
  const policy = (action) => c.adopt({ ...autonomousPolicy(), reviewers: ['sponsor'],
    rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'private', class: 'sensitive', do: action }] });
  await policy('blocked');
  withheld(await call(args), args, 'policy_blocked');
  await policy('review');
  const reviewed = await call(args);
  assert.equal(reviewed.decision.disposition, 'review');
  assert.equal(reviewed.result.structuredContent.preference.state, 'confirmed_subscription');
  privateFree(await c.personJson('/agents/api/reviews'), args);
  await c.adopt(heldPolicy());
  const pending = await call(args);
  withheld(pending, args);
  privateFree(await c.personJson('/agents/api/approvals'), args);
  const continuation = { requestState: pending.result.requestState };
  await restart();
  withheld(await call(args, continuation), args);
  const other = await pair(id, id + '-second');
  const changed = await call(other, continuation);
  privateFree(changed.body, other);
  withheld(changed, args, 'invalid_arguments');
  const decision = await c.decideApproval(pending);
  assert.equal(decision.body.approval.state, 'executed');
  privateFree(decision.body, args);
  const replay = () => call(args, continuation);
  const first = await replay();
  assert.equal(first.result.structuredContent.preference.state, 'confirmed_subscription');
  const original = first.result._meta[receipt];
  assert.equal(original.decision_id, pending.decision.id);
  privateFree(original, args);
  // A later bearer carries a consent of its own. It collects the same read under the authority that asked.
  const later = await call(args, { ...continuation, ...await grant({ consent: crypto.randomUUID() }) });
  assert.deepEqual(later.result._meta[receipt], original);
  assert.equal(later.result.structuredContent.preference.state, 'confirmed_subscription');
  await restart();
  const db = await database();
  await db.prepare(`INSERT INTO contact_suppressions(id,channel,destination_hash,cause,occurred_at,created_at,updated_at)
    VALUES ('block','email',?,'hard-bounce',?,?,?)`).bind(destinationHash(id + '@example.test'), at, at, at).run();
  const recovered = await replay();
  assert.deepEqual(recovered.result._meta[receipt], original);
  const fresh = recovered.result.structuredContent;
  assert.equal(fresh.preference.state, 'unknown');
  assert.deepEqual(fresh.suppression, { source: 'email_suppression', at: new Date(at).toISOString() });
  await db.batch([
    db.prepare("INSERT INTO subscriber_preferences(contact_id,revision,updated_at) VALUES (?,'r1',?)").bind(id, at),
    db.prepare("INSERT INTO subscriber_topic_opt_outs VALUES (?,'Orchard','Bulletin',?)").bind(id, at + 1),
  ]);
  const both = (await replay()).result.structuredContent;
  assert.equal(both.preference.source, 'sender_topic');
  assert.deepEqual(both.suppression, fresh.suppression);
  const wrong = await call(args, { ...continuation, ...await grant({ scope: 'reports:read' }) });
  assert.equal(wrong.status, 403);
  withheld(wrong, args, 'insufficient_scope');
  await c.adopt(heldPolicy(), { paused: true });
  withheld(await replay(), args, 'agents_paused');
  await c.adopt(heldPolicy(), { revoked: { agents: [], consents: [c.consent] } });
  const withdrawn = await replay();
  assert.equal(withdrawn.status, 401);
  withheld(withdrawn, args, 'unauthenticated');
  // Withdrawing the original consent closes the read to every later bearer too.
  withheld(await call(args, { ...continuation, ...await grant({ consent: crypto.randomUUID() }) }), args, 'approval_authority_lost');
  const audit = await c.personJson('/agents/api/audit?class=sensitive');
  assert.ok(audit.rows.some(row => row.tool === name && row.decision === 'review'));
  assert.equal(audit.differs_from_policy, 0);
  privateFree(audit, args);
  const count = table => db.prepare('SELECT count(*) n FROM ' + table).first('n');
  assert.equal(await count('agent_door_approvals'), 1);
  assert.equal(await count('agent_door_reviews'), 1);
  assert.equal(await count('agent_door_usage'), 2);
  assert.equal(await count('recipient_steps'), 0);
  assert.equal(await count('contact_history'), 0);
  await stop();
  const stopped = await call(args, await grant({ consent: crypto.randomUUID() }));
  assert.equal(stopped.status, 401);
  withheld(stopped, args, 'unauthenticated');
  await restart();
  withheld(await replay(), args, 'unauthenticated');
  await checkStores(await database(), args);
});

test('rejection and retirement withhold evidence and receipts on retained retries', async t => {
  const { c, call, add, restart, database } = await site(t);
  const args = await add('private-reader');
  await c.adopt(heldPolicy());
  const rejected = await call(args);
  withheld(rejected, args);
  const denial = await c.decideApproval(rejected, 'reject');
  assert.equal(denial.body.approval.state, 'rejected');
  privateFree(denial.body, args);
  const { grant, revoke } = await revocableAccess(c, scope);
  const pending = await call(args, grant);
  withheld(pending, args);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const retry = { requestState: pending.result.requestState };
  const poll = await revocableAccess(c, scope);
  const first = await call(args, { ...retry, ...poll.grant });
  assert.equal(first.result.structuredContent.preference.state, 'confirmed_subscription');
  await poll.revoke();
  withheld(await call(args, { ...retry, ...poll.grant }), args, 'unauthenticated');
  const next = await call(args, retry);
  assert.equal(next.result.structuredContent.preference.state, 'confirmed_subscription');
  assert.deepEqual(next.result._meta[receipt], first.result._meta[receipt]);
  await revoke();
  withheld(await call(args, retry), args, 'approval_authority_lost');
  await restart();
  withheld(await call(args, grant), args, 'unauthenticated');
  for (let attempt = 0; attempt < 2; attempt++) {
    withheld(await call(args, { requestState: rejected.result.requestState }), args, 'approval_rejected');
    withheld(await call(args, retry), args, 'approval_authority_lost');
  }
  const db = await database();
  assert.equal(await db.prepare('SELECT count(*) n FROM agent_door_usage').first('n'), 1);
  await checkStores(db, args);
  await checkRetirementAtReturn(t);
  await checkConfirmationAuthority(t);
  await checkTraceAuthority(t);
});

// Losing either credential at the audit of a reread strips the fresh result and original receipt. Use a fresh installation.
async function checkRetirementAtReturn(t) {
  const { c, add, database, call, grant } = await site(t);
  const args = await add('private-reader');
  await retireBoth({ c, database, call, grant }, args, result =>
    assert.equal(result.preference.state, 'confirmed_subscription'));
}

async function retireBoth({ c, database, call, grant }, args, check) {
  await c.adopt(heldPolicy());
  const pending = await call(args);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const retry = { requestState: pending.result.requestState };
  const first = await call(args, retry);
  check(first.result.structuredContent);
  assert.ok(first.result._meta[receipt].id);
  const db = await database();
  // Schedule just the retirement row at the audit boundary. The production
  // withdrawal trigger and both credential checks run unchanged.
  const retireDuringReturn = async (which, options, code) => {
    const credential = which === 'poll' ? "'local-poll', " + options.exp :
      "json_extract(saved,'$.businessAuthority.tokenId'), json_extract(saved,'$.businessAuthority.exp')";
    await db.prepare(`CREATE TRIGGER retire_${which} AFTER INSERT ON agent_door_audit
      WHEN json_extract(NEW.row,'$.outcome')='replayed'
      BEGIN
        INSERT INTO agent_door_access_revocations
        SELECT json_extract(saved,'$.businessAuthority.issuer'), json_extract(saved,'$.businessAuthority.origin'),
          json_extract(saved,'$.businessAuthority.business'), json_extract(saved,'$.businessAuthority.installation'),
          ${credential} FROM agent_door_approvals WHERE state='executed';
      END`).run();
    const denied = await call(args, { ...retry, ...await grant(options) });
    withheld(denied, args, code);
    await db.prepare('DROP TRIGGER retire_' + which).run();
  };
  await retireDuringReturn('poll', { jti: 'local-poll', exp: Math.floor(Date.now() / 1000) + 240 }, 'unauthenticated');
  const recovered = await call(args, retry);
  check(recovered.result.structuredContent);
  assert.deepEqual(recovered.result._meta[receipt], first.result._meta[receipt]);
  await retireDuringReturn('original', {}, 'approval_authority_lost');
  withheld(await call(args, retry), args, 'approval_authority_lost');
  assert.equal(await db.prepare('SELECT count(*) n FROM agent_door_access_revocations').first('n'), 2);
}

// Use a separate built installation for deterministic interleavings. The
// disposable queue fixture permits triggers and has no mail provider.
async function signupSite(t) {
  const installation = await queueInstallation(t, { signupChallenge });
  const c = installation.protocol;
  await c.adopt(autonomousPolicy());
  const sender = { displayName: 'Garden', fromEmail: 'news@example.test', replyToEmail: 'reply@example.test',
    physicalAddress: '12 Market Lane, Brisbane QLD 4000, Australia' };
  assert.equal((await c.personRequest('/api/settings/sender', { method: 'PUT', body: JSON.stringify(sender) })).status, 200);
  const email = 'private-reader@example.test';
  const disclosure = async () => (await (await c.request('/subscribe/info')).json()).disclosure;
  let host = 77;
  const post = (path, body) => c.request(path, { method: 'POST',
    headers: { Origin: c.origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.' + host++ },
    body: JSON.stringify(body) });
  // The view's medium sets the attribution source and so its hourly bucket.
  const view = async medium => {
    const response = await post('/subscribe/info', { embedded: false, ...(medium ? { medium } : {}) });
    assert.equal(response.status, 201);
    return (await response.json()).receipt;
  };
  const form_receipt = await view();
  const submit = async (email, receipt = form_receipt, extra = {}) => {
    const signup = await post('/subscribe', { email, consent: true, disclosure: await disclosure(), formReceipt: receipt,
      'cf-turnstile-response': crypto.randomUUID(), ...extra });
    assert.equal(signup.status, 202);
    assert.deepEqual(await signup.json(), { status: 'confirmation-required' });
  };
  // The hidden website field answers the same 202 without any capture.
  const honeypot = receipt => submit('bot@example.test', receipt, { website: 'https://spam.example' });
  const kiosk = async kioskEnabled => assert.equal((await c.personRequest('/api/audience/signup', { method: 'PUT',
    body: JSON.stringify({ frequencyDisclosure: 'Occasional newsletters', embedOrigins: [], kioskEnabled,
      kioskDeviceLabel: kioskEnabled ? 'Front desk' : '', challengeEnabled: true }) })).status, 200);
  await submit(email);
  return { ...installation, c, email, submit, honeypot, kiosk, view, selector: { form_receipt } };
}

const trace = 'mango.subscribers.trace';
async function checkTraceAuthority(t) {
  const { c, database, selector, submit, view, kiosk, email, restart, returnTo } = await signupSite(t);
  const grant = async changes => ({ token: await accessToken(c, { scope: 'confirmations:trace', ...changes }) });
  const call = async (args, options) => c.tool(trace, { ...args, embedded: false }, { ...await grant(), ...options });
  const status = async form_receipt => (await call({ form_receipt })).result.structuredContent.status;
  const captures = async form_receipt => (await database()).prepare(`SELECT count(*) n FROM signup_form_captures f
    JOIN signup_form_views v ON v.id=f.view_id WHERE v.receipt=?`).bind(form_receipt).first('n');
  const handoffs = async () => (await database()).prepare('SELECT count(*) n FROM consent_confirmations').first('n');
  const autonomous = await call(selector);
  assert.equal(autonomous.result.structuredContent.status, 'available');
  privateFree(autonomous.result._meta, selector);
  assert.deepEqual(autonomous.decision.classes.map(item => item.facts), [{ measure: 1, kind: 'signup_confirmation' }]);
  // One view can also answer 202 to a POST that made no capture, here a
  // pending repeat. Whichever case a manager holds, that view stays unknown.
  const repeated = await view();
  await submit('repeat-reader@example.test', repeated);
  assert.equal(await status(repeated), 'available');
  await submit('repeat-reader@example.test', repeated);
  const silentFirst = await view();
  await submit(email, silentFirst);
  await submit('later-reader@example.test', silentFirst);
  // Kiosk mode keeps the view out of reports, but its POST still uses the view.
  const kioskFirst = await view();
  await kiosk(true);
  await submit('kiosk-reader@example.test', kioskFirst);
  await kiosk(false);
  await submit('after-kiosk@example.test', kioskFirst);
  const collectedLater = await view();
  await submit('held-reader@example.test', collectedLater);
  const sent = await handoffs();
  for (const form_receipt of [repeated, silentFirst, kioskFirst]) {
    assert.equal(await captures(form_receipt), 1);
    assert.equal(await status(form_receipt), 'unavailable');
  }
  await retireBoth({ c, database, grant, call }, selector, result => {
    assert.equal(result.status, 'available');
    assert.equal(result.surface, 'subscribe');
  });
  // An approved read must still have the same capture at disclosure.
  const held = await call(selector);
  withheld(held, selector);
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed');
  const retry = () => call(selector, { requestState: held.result.requestState });
  const initial = (await retry()).result;
  assert.equal(initial.structuredContent.status, 'available');
  // A silent POST after approval leaves the approved collection unknown.
  const later = { form_receipt: collectedLater };
  const approved = await call(later);
  withheld(approved, later);
  assert.equal((await c.decideApproval(approved)).body.approval.state, 'executed');
  await submit('held-reader@example.test', collectedLater);
  assert.deepEqual((await call(later, { requestState: approved.result.requestState })).result.structuredContent, { status: 'unavailable', id: 'signup_confirmation' });
  assert.equal(await handoffs(), sent);
  if (process.env.MANGO_PREVIOUS_DIST) {
    const inspect = '/api/audience/landing-pages';
    const pages = await c.personJson(inspect);
    const count = async () => (await database()).prepare('SELECT count(*) n FROM agent_door_usage').first('n');
    const charged = await count();
    await returnTo(process.env.MANGO_PREVIOUS_DIST, { onlyRead: inspect });
    assert.deepEqual(await c.personJson(inspect), pages);
    assert.equal((await retry()).status, 503);
    assert.equal((await c.request('/subscribe', { method: 'POST' })).status, 503);
    await restart();
    const collected = (await retry()).result;
    assert.deepEqual(collected._meta[receipt], initial._meta[receipt]);
    assert.deepEqual(collected.structuredContent, { ...initial.structuredContent, as_of: collected.structuredContent.as_of });
    assert.equal(await count(), charged);
  }
  const db = await database();
  await db.prepare(`CREATE TRIGGER change_source AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed'
    BEGIN UPDATE signup_form_captures SET source='Other'; END`).run();
  withheld(await retry(), selector, 'insufficient_scope');
  await db.prepare('DROP TRIGGER change_source').run();
  assert.deepEqual((await retry()).result.structuredContent, { status: 'unavailable', id: 'signup_confirmation' });
  await db.prepare('UPDATE signup_form_captures SET source=(SELECT source FROM signup_form_views WHERE id=view_id)').run();
  assert.equal((await retry()).result.structuredContent.status, 'available');
  await db.prepare('UPDATE signup_form_captures SET confirmed_at=1').run();
  assert.deepEqual((await retry()).result.structuredContent, { status: 'unavailable', id: 'signup_confirmation' });
  await db.prepare('UPDATE signup_form_captures SET confirmed_at=NULL').run();
  assert.equal((await retry()).result.structuredContent.confirmed_at, null);
  const quiet = await handoffs();
  // A POST that commits before disclosure withholds the collected result.
  await db.prepare(`CREATE TRIGGER late_use AFTER INSERT ON agent_door_audit
    WHEN json_extract(NEW.row,'$.outcome')='replayed'
    BEGIN INSERT INTO signup_form_uses(view_id)
      SELECT id FROM signup_form_views WHERE receipt='${selector.form_receipt}'; END`).run();
  withheld(await retry(), selector, 'insufficient_scope');
  await db.prepare('DROP TRIGGER late_use').run();
  assert.deepEqual((await retry()).result.structuredContent, { status: 'unavailable', id: 'signup_confirmation' });
  assert.equal(await handoffs(), quiet);
  // Two real captures from one view stay ambiguous even if one is later erased.
  await submit('other-reader@example.test');
  assert.equal(await captures(selector.form_receipt), 2);
  assert.deepEqual((await retry()).result.structuredContent, { status: 'unavailable', id: 'signup_confirmation' });
  assert.equal(await handoffs(), quiet + 1);
  const { contacts } = await c.personJson('/api/contacts/search?address=' + encodeURIComponent(email));
  let { receipt: erasure } = await (await c.personRequest('/api/contacts/' + contacts[0].id, { method: 'DELETE' })).json();
  while (erasure.state === 'pending') {
    erasure = (await (await c.personRequest('/api/audience/erasures/' + erasure.reference + '/resume', { method: 'POST' })).json()).receipt;
  }
  assert.equal(erasure.state, 'complete');
  await restart();
  assert.deepEqual((await retry()).result.structuredContent, { status: 'unavailable', id: 'signup_confirmation' });
  await checkStores(await database(), selector, trace);
  if (process.env.MANGO_PREVIOUS_DIST) await checkTraceReturn(t, process.env.MANGO_PREVIOUS_DIST);
}

// Signed .38 records no POST per view, and its hidden-field 202 records
// nothing at all. Views it issues carry no epoch and advance the epoch; the
// operator advances it on every return. Earlier views and approvals stay unknown.
async function checkTraceReturn(t, previous) {
  const { c, database, submit, honeypot, view, restart, returnTo } = await signupSite(t);
  const grant = async () => ({ token: await accessToken(c, { scope: 'confirmations:trace' }) });
  const call = async (form_receipt, options) => c.tool(trace, { form_receipt, embedded: false }, { ...await grant(), ...options });
  const handoffs = async () => (await database()).prepare('SELECT count(*) n FROM consent_confirmations').first('n');
  await c.adopt(heldPolicy());
  const approve = async form_receipt => {
    const pending = await call(form_receipt);
    withheld(pending, { form_receipt });
    assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
    return async () => (await call(form_receipt, { requestState: pending.result.requestState })).result.structuredContent.status;
  };
  const status = async form_receipt => (await approve(form_receipt))();
  const epochStep = async () => (await database()).prepare('INSERT INTO signup_trace_epoch(id,epoch) VALUES(1,1) ON CONFLICT(id) DO UPDATE SET epoch=epoch+1').run();
  const recorded = async () => JSON.stringify((await (await database()).prepare('SELECT * FROM signup_form_uses ORDER BY id').all()).results);
  // An open .38 that issues a view: its own view, an earlier view and an earlier approval all become unknown.
  const approvedClean = await view();
  await submit('clean-reader@example.test', approvedClean);
  const collectClean = await approve(approvedClean);
  assert.equal(await collectClean(), 'available');
  const earlier = await view();
  const uses = await recorded();
  await returnTo(previous);
  const issued = await view();
  await honeypot(issued);
  await honeypot(earlier);
  assert.equal(await recorded(), uses);
  await restart();
  const sent = await handoffs();
  await submit('after-issued@example.test', issued);
  await submit('after-earlier@example.test', earlier);
  assert.equal(await handoffs(), sent + 2);
  assert.equal(await status(issued), 'unavailable');
  assert.equal(await status(earlier), 'unavailable');
  assert.equal(await collectClean(), 'unavailable');
  const fresh = await view();
  await submit('fresh-reader@example.test', fresh);
  assert.equal(await status(fresh), 'available');
  // An open .38 that issues no view leaves no trace. The return step closes it.
  const unseen = await view(), approvedFresh = await approve(fresh);
  assert.equal(await approvedFresh(), 'available');
  await returnTo(previous);
  await honeypot(unseen);
  await restart();
  await epochStep();
  await submit('after-unseen@example.test', unseen);
  assert.equal(await status(unseen), 'unavailable');
  assert.equal(await approvedFresh(), 'unavailable');
  const next = await view();
  await submit('next-reader@example.test', next);
  assert.equal(await status(next), 'available');
  assert.equal(await handoffs(), sent + 5);
}

async function checkConfirmationAuthority(t) {
  const { c, database, mismatchedSettings, applySettings, returnTo, restart, email, selector } = await signupSite(t);
  const { contacts } = await c.personJson('/api/contacts/search?address=' + encodeURIComponent(email));
  const path = '/api/contacts/' + contacts[0].id;
  const { consent } = await c.personJson(path);
  const issue = () => c.personRequest(path + '/confirmation-reference/' + consent[0].id + '?' +
    new URLSearchParams({ agent_id: c.agentId, client_id: 'rer-agent-conformance', consent: c.consent }));
  const grant = async changes => ({ token: await accessToken(c, { scope: 'confirmations:read', ...changes }) });
  assert.deepEqual((await c.mcp('tools/list', {}, await grant())).result.tools.map(tool => tool.name),
    ['mango.subscribers.confirmation']);
  const response = await issue();
  assert.equal(response.status, 200);
  const { list_ref, subscriber_ref } = await response.json();
  const args = { list_ref, subscriber_ref };
  const call = async (pair, options) => c.tool('mango.subscribers.confirmation', pair, { ...await grant(), ...options });
  const inspectTrace = async requestState => c.tool(trace, { ...selector, embedded: false },
    { ...await grant({ scope: 'confirmations:trace' }), requestState });
  assert.equal((await inspectTrace()).result.structuredContent.status, 'available');
  await mismatchedSettings(2);
  withheld(await inspectTrace(), selector, 'unauthenticated');
  assert.equal((await issue()).status, 404);
  withheld(await call(args), args, 'unauthenticated');
  await applySettings(3);
  const db = await database();
  for (const [event, outcome, code] of [['INSERT', 'running', 'agents_paused'], ['UPDATE', 'done', 'insufficient_scope']]) {
    await db.prepare(`CREATE TRIGGER pause_confirmation AFTER ${event} ON agent_door_audit
      WHEN json_extract(NEW.row,'$.tool')='mango.subscribers.confirmation' AND json_extract(NEW.row,'$.outcome')='${outcome}'
      BEGIN UPDATE agent_door_state SET local_paused=1 WHERE id=1; END`).run();
    withheld(await call(args), args, code);
    await db.prepare('DROP TRIGGER pause_confirmation').run();
    assert.equal(await db.prepare("SELECT json_extract(row,'$.outcome') outcome FROM agent_door_audit ORDER BY sequence DESC LIMIT 1").first('outcome'), 'refused');
    assert.equal((await c.personRequest('/agents/api/pause', { method: 'POST', body: '{"paused":false}' })).status, 200);
  }
  await db.prepare(`CREATE TRIGGER pause_trace AFTER UPDATE ON agent_door_audit
    WHEN json_extract(NEW.row,'$.tool')='mango.subscribers.trace' AND json_extract(NEW.row,'$.outcome')='done'
    BEGIN UPDATE agent_door_state SET local_paused=1 WHERE id=1; END`).run();
  withheld(await inspectTrace(), selector, 'insufficient_scope');
  await db.prepare('DROP TRIGGER pause_trace').run();
  assert.equal((await c.personRequest('/agents/api/pause', { method: 'POST', body: '{"paused":false}' })).status, 200);
  await retireBoth({ c, database, grant, call }, args, result => {
    assert.equal(result.status, 'available');
    assert.equal(result.surface, 'subscribe');
    assert.equal(result.confirmed_at, null);
  });
  const held = await inspectTrace();
  withheld(held, selector);
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed');
  const collect = () => inspectTrace(held.result.requestState);
  assert.equal((await collect()).result.structuredContent.status, 'available');
  await checkStores(db, { ...args, ...selector }, 'mango.subscribers.confirmation');

  await applySettings(4, true);
  withheld(await collect(), selector, 'unauthenticated');
  withheld(await inspectTrace(), selector, 'unauthenticated');
  withheld(await call(args), args, 'unauthenticated');
  assert.equal((await issue()).status, 404);
  const previous = process.env.MANGO_PREVIOUS_DIST;
  if (previous) {
    // Test the external maintenance boundary separately from discovery on a
    // disposable, online parent. Only the named native inspection may pass.
    const inspect = '/api/audience/landing-pages';
    const pages = await c.personJson(inspect);
    const retained = async () => {
      const d1 = await database();
      const tables = ['bs_settings', 'agent_door_state', 'agent_door_access_revocations', 'agent_door_usage',
        'agent_door_approvals', 'agent_door_audit', 'consent_evidence', 'consent_confirmations',
        'contact_history', 'external_cost_facts', 'recipient_steps', 'signup_form_captures', 'signup_form_views', 'signup_form_uses',
        'signup_form_events', 'audience_signup_requests'];
      return JSON.stringify(await Promise.all(tables.map(async table =>
        (await d1.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results)));
    };
    const before = await retained();
    await returnTo(previous, { onlyRead: inspect });
    assert.deepEqual(await c.personJson(inspect), pages);
    assert.equal((await issue()).status, 503);
    assert.equal((await call(args)).status, 503);
    assert.equal((await inspectTrace()).status, 503);
    assert.equal((await collect()).status, 503);
    assert.equal((await c.request('/subscribe', { method: 'POST' })).status, 503);
    await restart();
    assert.ok(await retained() === before, 'Stopped evidence changed across isolated undo');
    withheld(await inspectTrace(), selector, 'unauthenticated');
    withheld(await collect(), selector, 'unauthenticated');
    withheld(await call(args), args, 'unauthenticated');
    assert.equal((await issue()).status, 404);
  }
}
