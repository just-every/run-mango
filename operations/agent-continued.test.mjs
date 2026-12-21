import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { checkStores, privateFree, scope, site, withheld } from './fixtures/preferences.mjs';
import { choice } from './fixtures/continued.mjs';
import { revocableAccess } from './fixtures/agent-queues.mjs';

const id = 'private-reader';
const unavailable = { status: 'unavailable' };

test('only the separate continued pair works tomorrow under fresh short-lived Business access', async t => {
  const home = await site(t);
  const { c, add, call, read, pair, grant, returnTo } = home;
  const ordinary = await add(id), second = await pair(id, id + '-second');
  const initial = await grant();
  const first = await call(ordinary, initial);
  assert.equal(first.result.structuredContent.preference.state, 'confirmed_subscription');
  const owner = await choice(home);
  assert.equal((await owner.inspect()).continued, false);
  assert.equal((await c.request(owner.url)).status, 401);
  const detail = await c.personJson('/api/contacts/' + id);
  assert.equal(detail.canDelegatePreference, true);
  const request = owner.request(first.decision.id);
  const other = owner.url.replace('/' + id + '?', '/' + id + '-second?');
  assert.equal((await c.personRequest(other, { method: 'POST', body: JSON.stringify(request) })).status, 409);
  assert.equal((await c.personRequest(owner.url.replace(c.agentId, crypto.randomUUID()))).status, 409);
  assert.equal((await c.personRequest(owner.url, { method: 'POST', headers: { Origin: 'https://other.example.test' },
    body: JSON.stringify(request) })).status, 403);
  assert.equal((await owner.post({ ...request, email: 'wrong@example.test' })).status, 400);
  assert.equal((await owner.post({ ...request, decision_id: crypto.randomUUID() })).status, 409);
  const { args } = await owner.enable(first.decision.id);
  assert.ok(args.list_ref !== ordinary.list_ref);
  const status = await owner.inspect();
  assert.equal(status.selection, null);
  privateFree({ revision: status.revision }, args);
  assert.equal((await c.personJson(other)).continued, false);
  assert.deepEqual(await read({ ...args, list_ref: second.list_ref }), unavailable);
  assert.deepEqual(await read({ ...ordinary, list_ref: args.list_ref }), unavailable);
  assert.equal((await read(args)).preference.state, 'confirmed_subscription');
  const withdrawal = await c.personRequest('/api/contacts/' + id + '/opt-out', { method: 'POST', body: '{"channel":"email"}' });
  assert.equal(withdrawal.status, 200);
  // Discard the owner session. No native request or app call as a person from here.
  c.person.cookie = '';
  await returnTo('dist', { advanceMs: 25 * 3600000 });
  await c.adopt(autonomousPolicy());
  withheld(await call(args, initial), args, 'unauthenticated');
  assert.deepEqual(await read(ordinary), unavailable);
  const fresh = await read(args);
  assert.ok(Date.parse(fresh.as_of) - Date.parse(first.result.structuredContent.as_of) > 86400000);
  assert.equal(fresh.preference.state, 'unsubscribed');
  assert.equal(fresh.preference.source, 'email_opt_out');
  assert.match(fresh.note, /No permission/);
  assert.deepEqual((await read(args)).preference, fresh.preference);
});

test('withdrawal wins over duplicate owner requests, held reads and later regrant', async t => {
  const home = await site(t);
  const { c, call, add, read, grant, restart, database, stop } = home;
  const ordinary = await add(id);
  const first = await call(ordinary);
  const owner = await choice(home);
  const { args, withdraw } = await owner.enable(first.decision.id);
  await restart();
  const recovered = await owner.enable(first.decision.id);
  assert.ok(recovered.args.list_ref === args.list_ref && recovered.args.subscriber_ref === args.subscriber_ref);
  const other = await grant({ act: { sub: crypto.randomUUID(), name: 'Other', specialist: 'marketing' } });
  for (const access of [other, await grant({ consent: crypto.randomUUID() })]) {
    assert.deepEqual((await call(args, access)).result.structuredContent, unavailable);
  }
  withheld(await call(args, await grant({ scope: 'reports:read' })), args, 'insufficient_scope');
  for (const claims of [{ business: crypto.randomUUID() }, { aud: 'https://other.example.test/mcp' }]) {
    withheld(await call(args, await grant(claims)), args, 'unauthenticated');
  }
  await c.adopt(autonomousPolicy(), { paused: true });
  withheld(await call(args), args, 'agents_paused');
  await c.adopt({ ...autonomousPolicy(), rules: [{ id: 'all', class: '*', do: 'blocked' }] });
  withheld(await call(args), args, 'policy_blocked');
  await c.adopt({ ...autonomousPolicy(), reviewers: ['sponsor'], rules: [{ id: 'all', class: '*', do: 'review' }] });
  const review = await call(args);
  assert.equal(review.decision.disposition, 'review');
  privateFree(await c.personJson('/agents/api/reviews'), args);
  await c.adopt(heldPolicy());
  const access = await revocableAccess(c, scope);
  const held = await call(args, access.grant);
  withheld(held, args);
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed');
  const retry = { requestState: held.result.requestState };
  assert.equal((await call(args, retry)).result.structuredContent.preference.state, 'confirmed_subscription');
  await access.revoke();
  withheld(await call(args, access.grant), args, 'unauthenticated');
  withheld(await call(args, retry), args, 'approval_authority_lost');
  const pending = await call(args);
  withheld(pending, args);
  for (let attempt = 0; attempt < 2; attempt++) assert.equal((await withdraw()).status, 200);
  assert.equal((await owner.post(owner.request(first.decision.id))).status, 409);
  assert.equal((await owner.inspect()).continued, false);
  privateFree((await c.decideApproval(pending)).body, args);
  const stale = { requestState: pending.result.requestState };
  assert.deepEqual((await call(args, stale)).result.structuredContent, unavailable);
  const db = await database();
  await checkStores(db, args);
  const events = (await db.prepare("SELECT * FROM lifecycle_audit_entries WHERE action LIKE 'preference.%'").all()).results;
  assert.deepEqual(events.map(item => item.action).sort(), ['preference.continued', 'preference.ended']);
  privateFree(events, args);
  for (const action of ['preference.continued', 'preference.ended']) {
    const { entries } = await c.personJson('/api/activity?action=' + action);
    assert.equal(entries.length, 1);
    assert.equal(entries[0].objectId, c.agentId);
    assert.equal(entries[0].actorType, 'operator');
    privateFree(entries, args);
  }
  await c.adopt(autonomousPolicy());
  assert.equal((await read(ordinary)).preference.state, 'confirmed_subscription');
  const next = await choice(home);
  const fresh = await next.enable((await call(ordinary)).decision.id);
  assert.equal((await withdraw()).status, 409);
  assert.deepEqual(await read(args), unavailable);
  assert.equal((await read(fresh.args)).preference.state, 'confirmed_subscription');
  await c.adopt(heldPolicy());
  withheld(await call(fresh.args, stale), fresh.args, 'invalid_arguments');
  const another = await add('approved-reader');
  const selected = await choice(home, 'approved-reader');
  const approval = await call(another);
  withheld(approval, another);
  const decision = approval.decision.id;
  assert.equal((await selected.post(selected.request(decision))).status, 409);
  await c.decideApproval(approval);
  const answer = await call(another, { requestState: approval.result.requestState });
  assert.equal(answer.result.structuredContent.preference.state, 'confirmed_subscription');
  const authorized = await selected.enable(decision);
  withheld(await call(authorized.args), authorized.args);
  await stop();
  withheld(await call(fresh.args), fresh.args, 'unauthenticated');
  assert.equal(await db.prepare("SELECT ended FROM preference_access").first('ended'), 'stop');
  for (const table of ['contact_history', 'recipient_steps']) {
    assert.equal(await db.prepare('SELECT count(*) n FROM ' + table).first('n'), 0);
  }
});
