import assert from 'node:assert/strict';
import { choice } from './fixtures/continued.mjs';
import { test } from 'node:test';
import { at, name, site, withheld } from './fixtures/preferences.mjs';

test('equal newsletter totals cannot distinguish two private sender/topic choices', async t => {
  const home = await site(t);
  const { c, database, grant, list, read, pair, path, add, call, destinationHash } = home;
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
  assert.deepEqual(await read({ ...first, list_ref: second.list_ref }), { status: 'unavailable' });
  assert.deepEqual(await read({ ...first, subscriber_ref: first.subscriber_ref.slice(0, -1) + (first.subscriber_ref.endsWith('A') ? 'B' : 'A') }), { status: 'unavailable' });
  assert.equal((await read(pending)).preference.state, 'unknown');
  const agent = crypto.randomUUID();
  const otherAccess = await grant({ act: { sub: agent, name: 'Other', specialist: 'marketing' } });
  const wrongAgent = await call(first, otherAccess);
  assert.deepEqual(wrongAgent.result.structuredContent, { status: 'unavailable' });
  const otherPair = await c.personJson(path(id).replace(c.agentId, agent));
  assert.ok(first.list_ref !== otherPair.list_ref);
  assert.deepEqual(await read({ ...first, list_ref: otherPair.list_ref }), { status: 'unavailable' });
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
  const owner = await choice(home);
  const original = await call(first);
  const continued = await owner.enable(original.decision.id);
  const pendingChoice = await choice(home, 'pending-reader');
  await db.prepare("UPDATE consent_evidence SET message_category='Renamed' WHERE id=?").bind('pending-reader').run();
  assert.equal((await pendingChoice.post(pendingChoice.request(original.decision.id))).status, 409);
  await db.prepare("UPDATE consent_evidence SET message_category='Renamed' WHERE id=?").bind(id).run();
  assert.deepEqual(await read(first), { status: 'unavailable' });
  assert.deepEqual(await read(continued.args), { status: 'unavailable' });
  await db.prepare("UPDATE consent_evidence SET message_category='Bulletin' WHERE id=?").bind(id).run();
  assert.deepEqual(await read(continued.args), { status: 'unavailable' });
  const live = await (await choice(home)).enable((await call(first)).decision.id);
  const until = Date.now() + 3600000;
  await db.prepare('UPDATE subscriber_preferences SET paused_until=? WHERE contact_id=?').bind(until, id).run();
  assert.equal((await read(second)).paused_until, new Date(until).toISOString());
  const revoke = await c.personRequest('/agents/api/agents/' + c.agentId + '/revoke', { method: 'POST', body: '{}' });
  assert.equal(revoke.status, 200);
  withheld(await call(live.args), live.args, 'unauthenticated');
  assert.equal(await db.prepare('SELECT ended FROM preference_access WHERE evidence=?').bind(id).first('ended'), 'agent');
  const retired = await call(second);
  assert.equal(retired.status, 401);
  withheld(retired, second, 'unauthenticated');
  assert.equal((await c.personRequest(path(id, id + '-second'))).status, 404);
});

test('an operator withdrawal supersedes confirmation and erasure closes the reference', async t => {
  const home = await site(t);
  const { c, add, read, path } = home;
  const id = 'private-reader', args = await add(id);
  assert.equal((await read(args)).preference.state, 'confirmed_subscription');
  const continued = await (await choice(home)).enable((await home.call(args)).decision.id);
  const contact = '/api/contacts/' + id;
  const withdrawal = await c.personRequest(contact + '/opt-out', { method: 'POST', body: '{"channel":"email"}' });
  assert.equal(withdrawal.status, 200);
  const { preference } = await read(args);
  assert.equal(preference.state, 'unsubscribed');
  assert.equal(preference.source, 'email_opt_out');
  assert.ok(Number.isFinite(Date.parse(preference.at)));
  const erase = await c.personRequest(contact, { method: 'DELETE' });
  assert.equal(erase.status, 202);
  assert.deepEqual(await read(continued.args), { status: 'unavailable' });
  let { receipt } = await erase.json();
  assert.deepEqual(await read(args), { status: 'unavailable' });
  for (let i = 0; i < 600 && receipt.state === 'pending'; i++) {
    const response = await c.personRequest('/api/audience/erasures/' + receipt.reference + '/resume', { method: 'POST', body: '{}' });
    receipt = (await response.json()).receipt;
    assert.equal(response.status, receipt.state === 'complete' ? 200 : 202);
  }
  assert.equal(receipt.state, 'complete');
  assert.deepEqual(await read(continued.args), { status: 'unavailable' });
  assert.equal(await (await home.database()).prepare('SELECT count(*) n FROM preference_access').first('n'), 0);
  assert.deepEqual(await read(args), { status: 'unavailable' });
  assert.equal((await c.personRequest(path(id))).status, 404);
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
  assert.deepEqual(await away.read(local), { status: 'unavailable' });
  assert.deepEqual(await home.read({ ...local, subscriber_ref: foreign.subscriber_ref }), { status: 'unavailable' });

  const continued = await (await choice(home)).enable((await home.call(local)).decision.id);
  assert.deepEqual(await away.read(continued.args), { status: 'unavailable' });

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
  withheld(await home.call(continued.args, grant), continued.args, 'unauthenticated');
  assert.equal(await (await home.database()).prepare('SELECT ended FROM preference_access').first('ended'), 'role');
});
