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
  const replacement = await call(args, { ...continuation, ...await grant({ consent: crypto.randomUUID() }) });
  withheld(replacement, args, 'approval_authority_lost');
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
async function checkConfirmationAuthority(t) {
  const { protocol: c, database, mismatchedSettings, applySettings, returnTo, restart } = await queueInstallation(t, { signupChallenge });
  await c.adopt(autonomousPolicy());
  const sender = { displayName: 'Garden', fromEmail: 'news@example.test', replyToEmail: 'reply@example.test',
    physicalAddress: '12 Market Lane, Brisbane QLD 4000, Australia' };
  assert.equal((await c.personRequest('/api/settings/sender', { method: 'PUT', body: JSON.stringify(sender) })).status, 200);
  const email = 'private-reader@example.test';
  const { disclosure } = await (await c.request('/subscribe/info')).json();
  const signup = await c.request('/subscribe', { method: 'POST',
    headers: { Origin: c.origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.77' },
    body: JSON.stringify({ email, consent: true, disclosure, 'cf-turnstile-response': crypto.randomUUID() }) });
  assert.equal(signup.status, 202);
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
  await mismatchedSettings(2);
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
  await retireBoth({ c, database, grant, call }, args, result => {
    assert.equal(result.status, 'available');
    assert.equal(result.surface, 'subscribe');
    assert.equal(result.confirmed_at, null);
  });
  await checkStores(db, args, 'mango.subscribers.confirmation');

  await applySettings(4, true);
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
        'contact_history', 'external_cost_facts', 'recipient_steps'];
      return JSON.stringify(await Promise.all(tables.map(async table =>
        (await d1.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()).results)));
    };
    const before = await retained();
    await returnTo(previous, { onlyRead: inspect });
    assert.deepEqual(await c.personJson(inspect), pages);
    assert.equal((await issue()).status, 503);
    assert.equal((await call(args)).status, 503);
    assert.equal((await c.request('/subscribe', { method: 'POST' })).status, 503);
    await restart();
    assert.ok(await retained() === before, 'Stopped evidence changed across isolated undo');
    withheld(await call(args), args, 'unauthenticated');
    assert.equal((await issue()).status, 404);
  }
}
