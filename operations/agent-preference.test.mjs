import { checkWelcomeOverlap } from './fixtures/welcome-overlap.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autonomousPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { at, name, site, withheld } from './fixtures/preferences.mjs';

test('equal newsletter totals cannot distinguish two private sender/topic choices', async t => {
  const { c, database, grant, list, read, pair, path, add, call, destinationHash } = await site(t);
  const db = await database();
  const id = 'private-reader';
  const inventory = await c.personJson('/agents/api/agents');
  assert.ok(inventory.agents.some(agent => agent.id === c.agentId && !agent.revoked));
  const first = await add(id), other = await add('other-reader'), pending = await add('pending-reader', null);
  const second = await pair(id, id + '-second');
  const detail = await c.personJson('/api/contacts/' + id);
  assert.ok(detail.consent.some(item => item.id === id && item.brandOrLegalSender === 'Orchard' && item.messageCategory === 'Bulletin'));
  assert.ok(first.list_ref !== second.list_ref);
  assert.equal((await c.request(path(id))).status, 401);
  assert.equal((await c.personRequest(path(id, 'other-reader'))).status, 404);
  assert.equal((await c.personRequest(path(id) + '&email=private-reader%40example.test')).status, 400);
  const legacy = await grant({ scope: 'reports:read campaigns:read campaigns:write forms:read reports:eligibility' });
  assert.ok(!(await list(legacy)).includes(name));
  const denied = await call(first, legacy);
  assert.equal(denied.status, 403);
  withheld(denied, first, 'insufficient_scope');
  withheld(await call({ ...first, subscriber_ref: id + '@example.test' }), first, 'invalid_arguments');
  withheld(await call({ email: id + '@example.test' }), first, 'invalid_arguments');
  assert.deepEqual(await read({ ...first, list_ref: second.list_ref }), { status: 'unavailable', id: 'subscriber_preference' });
  assert.deepEqual(await read({ ...first, subscriber_ref: first.subscriber_ref.slice(0, -1) + (first.subscriber_ref.endsWith('A') ? 'B' : 'A') }), { status: 'unavailable', id: 'subscriber_preference' });
  assert.equal((await read(pending)).preference.state, 'unknown');
  const agent = crypto.randomUUID();
  const otherAccess = await grant({ act: { sub: agent, name: 'Other', specialist: 'marketing' } });
  const wrongAgent = await call(first, otherAccess);
  assert.deepEqual(wrongAgent.result.structuredContent, { status: 'unavailable', id: 'subscriber_preference' });
  const otherPair = await c.personJson(path(id).replace(c.agentId, agent));
  assert.ok(first.list_ref !== otherPair.list_ref);
  assert.deepEqual(await read({ ...first, list_ref: otherPair.list_ref }), { status: 'unavailable', id: 'subscriber_preference' });
  const wrongAudience = await call(first, await grant({ aud: 'https://other.example.test/mcp' }));
  assert.equal(wrongAudience.status, 401);
  withheld(wrongAudience, first, 'unauthenticated');
  await db.prepare('UPDATE consent_evidence SET confirmation_required=0, confirmed_at=? WHERE id=?').bind(at, 'pending-reader').run();
  assert.equal((await read(pending)).preference.state, 'unknown');
  await db.prepare('UPDATE consent_evidence SET confirmation_required=1, confirmed_at=? WHERE id=?').bind(Date.now() + 86400000, 'pending-reader').run();
  assert.equal((await read(pending)).preference.state, 'unknown');
  await db.prepare("UPDATE consent_evidence SET confirmed_at=?, consent_text='' WHERE id=?").bind(at, 'pending-reader').run();
  assert.equal((await read(pending)).preference.state, 'unknown');
  const totals = async () => (await c.tool('mango.newsletter.report', {}, legacy)).result.structuredContent.list.contacts_by_status;
  const before = await totals();
  assert.equal(before.subscribed, 3);
  const confirmed = await read(first);
  assert.ok(![...Object.values(first), id, 'Orchard', 'Bulletin', '@example.test', 'private-source', 'private-text']
    .some(value => JSON.stringify(confirmed).includes(value)));
  assert.deepEqual(confirmed.preference, { state: 'confirmed_subscription', source: 'confirmation_required_consent', at: new Date(at).toISOString() });
  assert.equal(confirmed.suppression, null);
  await db.batch([
    db.prepare("INSERT INTO subscriber_preferences(contact_id,revision,updated_at) VALUES (?,'r1',?)").bind(id, at),
    db.prepare("INSERT INTO subscriber_topic_opt_outs VALUES (?,'Orchard','Bulletin',?)").bind(id, at + 1),
  ]);
  assert.deepEqual(await totals(), before);
  assert.deepEqual((await read(first)).preference, { state: 'unsubscribed', source: 'sender_topic', at: new Date(at + 1).toISOString() });
  for (const scoped of [other, second]) assert.deepEqual((await read(scoped)).preference, confirmed.preference);
  await db.prepare("DELETE FROM subscriber_topic_opt_outs WHERE contact_id=?").bind(id).run();
  assert.deepEqual((await read(first)).preference, confirmed.preference);
  // A retained withdrawal beats an imported confirmation, even on a
  // subscribed contact. A later Mango proof restores only its own list.
  await db.prepare(`INSERT INTO surviving_opt_outs(id,destination_hash,channel,reason,occurred_at,created_at,updated_at)
    VALUES ('old',?,'email','recipient-unsubscribe',?,?,?)`).bind(destinationHash(id + '@example.test'), at - 1, at - 1, at - 1).run();
  assert.equal((await read(first)).preference.source, 'email_opt_out');
  await db.prepare(`INSERT INTO consent_confirmations(id,consent_evidence_id,contact_id,channel,token_digest,
    sent_at,expires_at,confirmed_at,created_at,updated_at) VALUES ('proof',?,?,'email','synthetic',?,?,?,?,?)`)
    .bind(id, id, at, at + 1, at, at, at).run();
  assert.equal((await read(first)).preference.source, 'mango_reconfirmation');
  assert.equal((await read(second)).preference.state, 'unknown');
  await db.prepare("UPDATE consent_evidence SET message_category='Renamed' WHERE id=?").bind(id).run();
  assert.deepEqual(await read(first), { status: 'unavailable', id: 'subscriber_preference' });
  const until = Date.now() + 3600000;
  await db.prepare('UPDATE subscriber_preferences SET paused_until=? WHERE contact_id=?').bind(until, id).run();
  assert.equal((await read(second)).paused_until, new Date(until).toISOString());
  const revoke = await c.personRequest('/agents/api/agents/' + c.agentId + '/revoke', { method: 'POST', body: '{}' });
  assert.equal(revoke.status, 200);
  const retired = await call(second);
  assert.equal(retired.status, 401);
  withheld(retired, second, 'unauthenticated');
  assert.equal((await c.personRequest(path(id, id + '-second'))).status, 404);
  await checkWelcomeOverlap(t);
});

test('an operator withdrawal supersedes confirmation and erasure closes the reference', async t => {
  const { c, add, read, path, grant, database } = await site(t);
  const id = 'private-reader', args = await add(id);
  // The company's policy holds an agent's opt-out. Only the owner's page names the reader.
  await c.adopt({ ...autonomousPolicy(), rules: [{ id: 'sign', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] });
  const db = await database(), writer = await grant({ scope: 'preferences:write' });
  const leave = (name, key = crypto.randomUUID()) => c.tool('mango.subscribers.unsubscribe',
    { email: name + '@example.test', reason: 'support', idempotency_key: key }, writer);
  await add('leaving-reader');
  const key = crypto.randomUUID(), held = await leave('leaving-reader', key);
  assert.equal(held.result.resultType, 'input_required');
  assert.ok(!JSON.stringify(held.body).includes('leaving-reader'));
  const status = name => db.prepare('SELECT channel_status FROM contact_email_addresses WHERE contact_id=?').bind(name).first('channel_status');
  assert.equal(await status('leaving-reader'), 'subscribed');
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed');
  assert.equal(await status('leaving-reader'), 'unsubscribed');
  assert.equal((await leave('leaving-reader', key)).result.structuredContent.status, 'opted_out');
  assert.deepEqual(await db.prepare("SELECT actor_type,actor_id,entity_id,detail_json FROM lifecycle_audit_entries WHERE action='contact.opt-out-recorded'").first(),
    { actor_type: 'agent', actor_id: c.agentId, entity_id: 'leaving-reader', detail_json: '{"channel":"email","reason":"support"}' });
  // This one is still waiting when the reader is erased.
  await leave(id);
  const named = () => db.prepare("SELECT count(*) n FROM agent_door_approvals WHERE instr(saved,'private-reader@')>0").first('n');
  assert.equal(await named(), 1);
  await c.adopt(autonomousPolicy());
  // A reader who signed up again and asks once more is a new request. Repeats of it are not.
  const requests = () => db.prepare("SELECT count(*) n FROM contact_history WHERE contact_id='leaving-reader' AND kind='opt-out'").first('n');
  await leave('leaving-reader');
  assert.equal(await requests(), 1);
  await db.prepare("UPDATE consent_evidence SET occurred_at=? WHERE id='leaving-reader'").bind(Date.now()).run();
  await leave('leaving-reader');
  await leave('leaving-reader');
  assert.equal(await requests(), 2);
  assert.equal((await read(args)).preference.state, 'confirmed_subscription');
  const contact = '/api/contacts/' + id;
  const withdrawal = await c.personRequest(contact + '/opt-out', { method: 'POST', body: '{"channel":"email"}' });
  assert.equal(withdrawal.status, 200);
  const { preference } = await read(args);
  assert.equal(preference.state, 'unsubscribed');
  assert.equal(preference.source, 'email_opt_out');
  assert.ok(Number.isFinite(Date.parse(preference.at)));
  const erase = await c.personRequest(contact, { method: 'DELETE' });
  assert.equal(erase.status, 202);
  let { receipt } = await erase.json();
  assert.deepEqual(await read(args), { status: 'unavailable', id: 'subscriber_preference' });
  for (let i = 0; i < 600 && receipt.state === 'pending'; i++) {
    const response = await c.personRequest('/api/audience/erasures/' + receipt.reference + '/resume', { method: 'POST', body: '{}' });
    receipt = (await response.json()).receipt;
    assert.equal(response.status, receipt.state === 'complete' ? 200 : 202);
  }
  assert.equal(receipt.state, 'complete');
  assert.equal(await named(), 0);
  assert.deepEqual(await read(args), { status: 'unavailable', id: 'subscriber_preference' });
  assert.equal((await c.personRequest(path(id))).status, 404);
  await checkChangeAtReturn(t);
});

test('identical records and agent IDs stay separate across installations and owner changes', async t => {
  const home = await site(t);
  const away = await site(t);
  away.c.agentId = home.c.agentId;
  assert.deepEqual(await away.list(), [name]);
  const id = 'private-reader';
  const local = await home.add(id), foreign = await away.add(id);
  assert.ok(local.list_ref !== foreign.list_ref);
  assert.equal((await away.read(foreign)).preference.state, 'confirmed_subscription');
  assert.deepEqual(await away.read(local), { status: 'unavailable', id: 'subscriber_preference' });
  assert.deepEqual(await home.read({ ...local, subscriber_ref: foreign.subscriber_ref }), { status: 'unavailable', id: 'subscriber_preference' });

  // Introduce a second synthetic owner, then remove the original sponsor's
  // product authority through the desk while the same grant is still current.
  const db = await home.database();
  const owner = await db.prepare('SELECT owner_id FROM operator_role_settings').first('owner_id');
  await db.batch([
    db.prepare(`INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
      VALUES('second','second@example.test','Second','owner','active',?)`).bind(Date.now()),
    db.prepare(`INSERT INTO operators(id,email,display_name,created_at,updated_at)
      SELECT id,email,display_name,created_at,created_at FROM oa_operators WHERE id='second'`),
  ]);
  const grant = await home.grant();
  for (const [operator, role] of [['second', 'owner'], [owner, 'analyst']]) {
    const change = await home.c.personRequest('/api/operators/' + operator + '/role', {
      method: 'PUT', body: JSON.stringify({ role }),
    });
    assert.equal(change.status, 200);
  }
  await home.restart();
  assert.equal((await home.c.personRequest(home.path(id))).status, 403);
  const denied = await home.call(local, grant);
  assert.equal(denied.status, 401);
  withheld(denied, local, 'unauthenticated');
  await checkDelegationBinding(t);
});

// Preference pairs require the named client and consent across Pause, withdrawal and Stop. Use a fresh installation.
async function checkDelegationBinding(t) {
  const { c, add, pair, path, call, grant, read, mismatchedSettings, applySettings } = await site(t);
  const id = 'private-reader', args = await add(id);
  for (const changes of [{ client_id: 'another-client' }, { consent: crypto.randomUUID() }]) {
    assert.deepEqual((await call(args, await grant(changes))).result.structuredContent, { status: 'unavailable', id: 'subscriber_preference' });
  }
  for (const field of ['client_id', 'consent']) {
    const incomplete = new URL(path(id), c.origin);
    incomplete.searchParams.delete(field);
    assert.equal((await c.personRequest(incomplete.pathname + incomplete.search)).status, 400);
  }
  const closed = async () => assert.equal((await c.personRequest(path(id))).status, 404);
  await mismatchedSettings(2);
  await closed();
  withheld(await call(args), args, 'unauthenticated');
  await applySettings(3);
  assert.equal((await read(args)).preference.state, 'confirmed_subscription');
  await c.adopt(autonomousPolicy(), { paused: true });
  await closed();
  withheld(await call(args), args, 'agents_paused');
  await c.adopt(autonomousPolicy(), { revoked: { agents: [], consents: [c.consent] } });
  await closed();
  withheld(await call(args), args, 'unauthenticated');
  c.consent = crypto.randomUUID();
  assert.deepEqual(await read(args), { status: 'unavailable', id: 'subscriber_preference' });
  const fresh = await pair(id);
  assert.equal((await read(fresh)).preference.state, 'confirmed_subscription');
  await applySettings(4, true);
  await c.adopt(autonomousPolicy(), { paused: true });
  assert.equal((await c.personJson('/agents/api/policy/head')).head.paused, true);
  await closed();
  withheld(await call(fresh), fresh, 'unauthenticated');
}

// A changed native record at final audit removes the read scope before return. Use a fresh installation.
async function checkChangeAtReturn(t) {
  const { add, database, call, read } = await site(t);
  const args = await add('private-reader');
  const db = await database();
  // Deterministic D1 interleaving after native projection, before the final guard.
  await db.prepare(`CREATE TRIGGER change_at_return AFTER UPDATE ON agent_door_audit
    WHEN json_extract(NEW.row,'$.tool')='${name}' AND json_extract(NEW.row,'$.outcome')='done'
    BEGIN UPDATE consent_evidence SET message_category='Changed' WHERE id='private-reader'; END`).run();
  withheld(await call(args), args, 'insufficient_scope');
  assert.deepEqual(await db.prepare("SELECT json_extract(row,'$.outcome') outcome FROM agent_door_audit ORDER BY sequence DESC LIMIT 1").first(),
    { outcome: 'refused' });
  assert.deepEqual(await read(args), { status: 'unavailable', id: 'subscriber_preference' });
}
