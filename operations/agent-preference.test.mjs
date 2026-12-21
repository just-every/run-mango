import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs';
import { at, name, privateFree, site } from './fixtures/preferences.mjs';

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
  const legacy = await grant({ scope: 'reports:read campaigns:read campaigns:write forms:read reports:eligibility' });
  assert.ok(!(await list(legacy)).includes(name));
  const denied = await call(first, legacy);
  assert.equal(denied.status, 403);
  privateFree(denied.body, first);
  assert.equal(errorCode(await call({ ...first, subscriber_ref: id + '@example.test' })), 'invalid_arguments');
  assert.equal(errorCode(await call({ email: id + '@example.test' })), 'invalid_arguments');
  assert.deepEqual(await read({ ...first, list_ref: second.list_ref }), { status: 'unavailable' });
  assert.deepEqual(await read({ ...first, subscriber_ref: first.subscriber_ref.slice(0, -1) + (first.subscriber_ref.endsWith('A') ? 'B' : 'A') }), { status: 'unavailable' });
  assert.equal((await read(pending)).preference.state, 'unknown');
  const wrongAgent = await call(first, await grant({ act: { sub: crypto.randomUUID(), name: 'Other', specialist: 'marketing' } }));
  assert.deepEqual(wrongAgent.result.structuredContent, { status: 'unavailable' });
  const wrongAudience = await call(first, await grant({ aud: 'https://other.example.test/mcp' }));
  assert.equal(wrongAudience.status, 401);
  privateFree(wrongAudience.body, first);
  await db.prepare('UPDATE consent_evidence SET confirmation_required=0, confirmed_at=? WHERE id=?').bind(at, 'pending-reader').run();
  assert.equal((await read(pending)).preference.state, 'unknown');
  await db.prepare('UPDATE consent_evidence SET confirmation_required=1, confirmed_at=? WHERE id=?').bind(Date.now() + 86400000, 'pending-reader').run();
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
  for (const pair of [other, second]) assert.deepEqual((await read(pair)).preference, confirmed.preference);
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
  assert.deepEqual(await read(first), { status: 'unavailable' });
  const revoke = await c.personRequest('/agents/api/agents/' + c.agentId + '/revoke', { method: 'POST', body: '{}' });
  assert.equal(revoke.status, 200);
  const retired = await call(second);
  assert.equal(retired.status, 401);
  privateFree(retired.body, second);
  assert.equal((await c.personRequest(path(id, id + '-second'))).status, 404);
});

test('a held read keeps no reference or outcome, and a lost reply never replays stale evidence', async t => {
  const { c, add, database, restart, pair, call, grant, destinationHash, stop } = await site(t);
  const id = 'private-reader', args = await add(id);
  const policy = (action) => c.adopt({ ...autonomousPolicy(), reviewers: ['sponsor'],
    rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'private', class: 'sensitive', do: action }] });
  const refused = (answer, code) => {
    privateFree(answer.body, args);
    assert.equal(errorCode(answer), code);
  };
  await policy('blocked');
  refused(await call(args), 'policy_blocked');
  await policy('review');
  const reviewed = await call(args);
  assert.equal(reviewed.decision.disposition, 'review');
  assert.equal(reviewed.result.structuredContent.preference.state, 'confirmed_subscription');
  privateFree(await c.personJson('/agents/api/reviews'), args);
  await c.adopt(heldPolicy());
  const pending = await call(args);
  assert.equal(pending.result.resultType, 'input_required');
  privateFree(pending.body, args);
  privateFree(await c.personJson('/agents/api/approvals'), args);
  const continuation = { requestState: pending.result.requestState };
  privateFree((await call(args, continuation)).body, args);
  const changed = await call(await pair(id, id + '-second'), continuation);
  refused(changed, 'invalid_arguments');
  const decision = await c.decideApproval(pending);
  assert.equal(decision.body.approval.state, 'executed');
  privateFree(decision.body, args);
  const replay = () => call(args, continuation);
  assert.equal((await replay()).result.structuredContent.preference.state, 'confirmed_subscription');
  const replacement = await call(args, { ...continuation, ...await grant({ consent: crypto.randomUUID() }) });
  assert.deepEqual(replacement.result.structuredContent, { status: 'unavailable' });
  await restart();
  const db = await database();
  await db.prepare(`INSERT INTO contact_suppressions(id,channel,destination_hash,cause,occurred_at,created_at,updated_at)
    VALUES ('block','email',?,'hard-bounce',?,?,?)`).bind(destinationHash(id + '@example.test'), at, at, at).run();
  const fresh = (await replay()).result.structuredContent;
  assert.equal(fresh.preference.state, 'unknown');
  assert.deepEqual(fresh.suppression, { source: 'email_suppression', at: new Date(at).toISOString() });
  const wrong = await call(args, { ...continuation, ...await grant({ scope: 'reports:read' }) });
  assert.equal(wrong.status, 403);
  privateFree(wrong.body, args);
  await c.adopt(heldPolicy(), { paused: true });
  refused(await replay(), 'agents_paused');
  await c.adopt(heldPolicy(), { revoked: { agents: [], consents: [c.consent] } });
  const withdrawn = await replay();
  assert.equal(withdrawn.status, 401);
  privateFree(withdrawn.body, args);
  const audit = await c.personJson('/agents/api/audit?class=sensitive');
  assert.ok(audit.rows.some(row => row.tool === name && row.decision === 'review'));
  assert.equal(audit.differs_from_policy, 0);
  privateFree(audit, args);
  for (const table of ['audit', 'events', 'reviews', 'approvals', 'calls']) {
    const rows = (await db.prepare('SELECT * FROM agent_door_' + table).all()).results;
    privateFree(rows, args);
    if (table === 'approvals' || table === 'reviews') assert.equal(rows.length, 1);
    if (table === 'audit') assert.ok(rows.some(row => JSON.parse(row.row).tool === name));
  }
  assert.equal(await db.prepare('SELECT count(*) n FROM recipient_steps').first('n'), 0);
  assert.equal(await db.prepare('SELECT count(*) n FROM contact_history').first('n'), 0);
  await stop();
  const stopped = await call(args, await grant({ consent: crypto.randomUUID() }));
  assert.equal(stopped.status, 401);
  privateFree(stopped.body, args);
});

test('an operator withdrawal supersedes confirmation and erasure closes the reference', async t => {
  const { c, add, read, path } = await site(t);
  const id = 'private-reader', args = await add(id);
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
  assert.deepEqual(await read(args), { status: 'unavailable' });
  for (let i = 0; i < 600 && receipt.state === 'pending'; i++) {
    const response = await c.personRequest('/api/audience/erasures/' + receipt.reference + '/resume', { method: 'POST', body: '{}' });
    receipt = (await response.json()).receipt;
    assert.equal(response.status, receipt.state === 'complete' ? 200 : 202);
  }
  assert.equal(receipt.state, 'complete');
  assert.deepEqual(await read(args), { status: 'unavailable' });
  assert.equal((await c.personRequest(path(id))).status, 404);
});
