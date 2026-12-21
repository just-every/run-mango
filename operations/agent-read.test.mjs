import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autonomousPolicy, heldPolicy, policyEnvelope } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs';
import { queueInstallation, revocableAccess } from './fixtures/agent-queues.mjs';
import { name, scope, site, withheld } from './fixtures/preferences.mjs';

const receipt = 'com.runeditrun/receipt';
const draft = 'mango.issues.draft';
const issue = () => ({ subject: 'Local bulletin', body_html: '<p>Local</p>', idempotency_key: crypto.randomUUID() });

test('signed settings constrain even the first policy and retained mismatches close reads and writes', async t => {
  const { protocol: c, database, mismatchedSettings, applySettings } = await queueInstallation(t);
  const post = async context => {
    const { policy } = await policyEnvelope(context, autonomousPolicy());
    const response = await c.request('/api/rer/agent-policy', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'policy_stale');
  };
  const head = async () => (await c.personJson('/agents/api/policy/head')).head;
  await post({ ...c, business: crypto.randomUUID() });
  assert.equal(await head(), null);
  await c.adopt(autonomousPolicy());
  const current = await head();
  const args = issue();
  const saved = await c.tool(draft, args);
  assert.equal(saved.result.structuredContent.saved, true);
  const report = () => c.tool('mango.newsletter.report', {});
  assert.equal((await report()).result.structuredContent.issue_total, 1);
  await mismatchedSettings(2);
  await post(c);
  assert.deepEqual(await head(), current);
  for (const denied of [await report(), await c.mcp('tools/list', {}), await c.tool(draft, issue()), await c.tool(draft, args)]) {
    assert.equal(denied.status, 401);
    assert.ok(!JSON.stringify(denied.body).includes('issue_total'));
    assert.equal(denied.result?._meta?.[receipt], undefined);
  }
  await applySettings(3);
  assert.equal((await report()).result.structuredContent.issue_total, 1);
  assert.deepEqual((await c.tool(draft, args)).result.structuredContent, saved.result.structuredContent);
  const db = await database();
  assert.equal(await db.prepare('SELECT count(*) n FROM campaigns').first('n'), 1);

  // Make Pause visible after a successful report, in its final audit write.
  await db.prepare(`CREATE TRIGGER pause_at_return AFTER UPDATE ON agent_door_audit
    WHEN json_extract(NEW.row,'$.tool')='mango.newsletter.report' AND json_extract(NEW.row,'$.outcome')='done'
    BEGIN UPDATE agent_door_state SET local_paused=1 WHERE id=1; END`).run();
  const paused = await report();
  assert.equal(errorCode(paused), 'agents_paused');
  assert.equal(paused.result?.structuredContent, undefined);
  assert.ok(!/issue_total|contacts_by_status|Local bulletin|com.runeditrun\/receipt/.test(JSON.stringify(paused.body)));
  await db.prepare('DROP TRIGGER pause_at_return').run();
  assert.equal(errorCode(await report()), 'agents_paused');
  assert.equal((await c.personRequest('/agents/api/pause', { method: 'POST', body: '{"paused":false}' })).status, 200);
  assert.equal((await report()).result.structuredContent.issue_total, 1);
});

test('preference pairs require the named client and consent across Pause, withdrawal and Stop', async t => {
  const { c, add, pair, path, call, grant, read, mismatchedSettings, applySettings } = await site(t);
  const id = 'private-reader', args = await add(id);
  for (const changes of [{ client_id: 'another-client' }, { consent: crypto.randomUUID() }]) {
    assert.deepEqual((await call(args, await grant(changes))).result.structuredContent, { status: 'unavailable' });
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
  assert.deepEqual(await read(args), { status: 'unavailable' });
  const fresh = await pair(id);
  assert.equal((await read(fresh)).preference.state, 'confirmed_subscription');
  await applySettings(4, true);
  await c.adopt(autonomousPolicy(), { paused: true });
  assert.equal((await c.personJson('/agents/api/policy/head')).head.paused, true);
  await closed();
  withheld(await call(fresh), fresh, 'unauthenticated');
});

test('a changed native record at final audit removes the read scope before return', async t => {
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
  assert.deepEqual(await read(args), { status: 'unavailable' });
});

test('a polling retirement leaves the approved read intact, original retirement ends it', async t => {
  const { c, add, call } = await site(t);
  const args = await add('private-reader');
  await c.adopt(heldPolicy());
  const original = await revocableAccess(c, scope), poll = await revocableAccess(c, scope);
  const pending = await call(args, original.grant);
  withheld(pending, args);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const retry = { requestState: pending.result.requestState };
  const first = await call(args, { ...retry, ...poll.grant });
  assert.equal(first.result.structuredContent.preference.state, 'confirmed_subscription');
  await poll.revoke();
  withheld(await call(args, { ...retry, ...poll.grant }), args, 'unauthenticated');
  const next = await call(args, retry);
  assert.equal(next.result.structuredContent.preference.state, 'confirmed_subscription');
  assert.deepEqual(next.result._meta[receipt], first.result._meta[receipt]);
  await original.revoke();
  withheld(await call(args, retry), args, 'approval_authority_lost');
});

test('collecting the original draft at its daily limit leaves one effect and one charge', async t => {
  const { protocol: c, database, restart } = await queueInstallation(t);
  await c.adopt({ ...autonomousPolicy(), rules: [
    { id: 'default', class: '*', do: 'blocked' },
    { ...heldPolicy().rules[0], seed: 'mango', max_per_day: 1 },
  ] });
  const args = issue();
  const pending = await c.tool(draft, args);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const first = await c.tool(draft, args);
  assert.equal(first.result.structuredContent.saved, true);
  await restart();
  assert.equal(errorCode(await c.tool(draft, issue())), 'policy_blocked');
  const collected = await c.tool(draft, args);
  assert.deepEqual(collected.result.structuredContent, first.result.structuredContent);
  assert.ok(first.result._meta[receipt]?.id);
  assert.deepEqual(collected.result._meta[receipt], first.result._meta[receipt]);
  assert.deepEqual(await (await database()).prepare(`SELECT count(*) drafts,
    (SELECT count(*) FROM agent_door_usage) charges FROM campaigns`).first(), { drafts: 1, charges: 1 });
});

test('losing either credential at the audit of a reread strips the fresh result and original receipt', async t => {
  const { c, add, database, call, grant } = await site(t);
  const args = await add('private-reader');
  await c.adopt(heldPolicy());
  const pending = await call(args);
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const retry = { requestState: pending.result.requestState };
  const first = await call(args, retry);
  assert.equal(first.result.structuredContent.preference.state, 'confirmed_subscription');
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
  assert.equal(recovered.result.structuredContent.preference.state, 'confirmed_subscription');
  assert.deepEqual(recovered.result._meta[receipt], first.result._meta[receipt]);
  await retireDuringReturn('original', {}, 'approval_authority_lost');
  withheld(await call(args, retry), args, 'approval_authority_lost');
  assert.equal(await db.prepare('SELECT count(*) n FROM agent_door_access_revocations').first('n'), 2);
});
