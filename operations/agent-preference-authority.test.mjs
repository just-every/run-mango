import assert from 'node:assert/strict';
import { test } from 'node:test';
import { autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { revocableAccess } from './fixtures/agent-queues.mjs';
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
  assert.equal((await call(args, retry)).result.structuredContent.preference.state, 'confirmed_subscription');
  await revoke();
  await restart();
  withheld(await call(args, grant), args, 'unauthenticated');
  for (let attempt = 0; attempt < 2; attempt++) {
    withheld(await call(args, { requestState: rejected.result.requestState }), args, 'approval_rejected');
    withheld(await call(args, retry), args, 'approval_authority_lost');
  }
  const db = await database();
  assert.equal(await db.prepare('SELECT count(*) n FROM agent_door_usage').first('n'), 1);
  await checkStores(db, args);
});
