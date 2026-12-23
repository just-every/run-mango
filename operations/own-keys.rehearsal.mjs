import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { queueInstallation } from './fixtures/agent-queues.mjs';
import { ownKeys } from './fixtures/own-keys.mjs';

// One store of a paired installation: the published .48 Worker, this one, .48 again, and this one again.
test('update a paired installation from .48 with its people, readers, stops, waiting approvals and Business access, and go back', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST;
  assert.ok(previous, 'Set MANGO_PREVIOUS_DIST to the unmodified .48 dist');
  const { protocol: c, database, migrate, returnTo, restart } = await queueInstallation(t, { through: '0142' });
  await returnTo(previous);
  const owner = ownKeys(c);
  const zone = time_zone => ({ time_zone, idempotency_key: randomUUID() });
  const change = args => c.tool('mango.settings.time_zone', args);
  const works = async answer => {
    const { status, result, body } = await answer;
    assert.equal(status, 200, JSON.stringify(body));
    assert.equal(result.isError, false, JSON.stringify(body));
  };
  const people = async () => (await (await database()).prepare('SELECT id,email,role,status,version FROM oa_operators ORDER BY id').all()).results;
  await (await database()).prepare("INSERT INTO oa_operators(id,email,display_name,role,status,version,created_at) VALUES('author-1','author@example.test','Author','member','active',1,1)").run();
  const before = await people();
  // Three readers. One stopped on .48, one will tell another tool to stop, one stays.
  const readers = ['left', 'told', 'stays'].map(name => name + '@example.test');
  for (const email of readers) await (await database()).batch([
    (await database()).prepare("INSERT INTO contacts(id,email,display_name,email_status,sms_status,created_at,updated_at) VALUES(?1,?1,'Reader','subscribed','non-subscribed',1,1)").bind(email),
    (await database()).prepare("INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,created_at,updated_at) VALUES(?1,?1,?1,'subscribed',1,1)").bind(email),
  ]);
  const standing = async () => Object.fromEntries((await (await database()).prepare('SELECT email,email_status status FROM contacts ORDER BY email').all()).results.map(row => [row.email, row.status]));
  const stops = async () => (await (await database()).prepare('SELECT destination_hash,reason,occurred_at FROM surviving_opt_outs ORDER BY destination_hash,reason').all()).results;
  const leave = async email => {
    const answer = await c.tool('mango.subscribers.unsubscribe', { email, reason: 'email', idempotency_key: randomUUID() });
    if (answer.result?.resultType === 'input_required') assert.equal((await c.decideApproval(answer)).body.approval.state, 'executed');
    else await works(answer);
  };
  await c.adopt({ ...heldPolicy(), rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'ask', class: 'standard', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] });
  const doneArgs = zone('Australia/Brisbane'), waitingArgs = zone('Europe/Zurich');
  const done = await change(doneArgs);
  assert.equal((await c.decideApproval(done)).body.approval.state, 'executed');
  const collected = await change(doneArgs);
  await works(collected);
  const waiting = await change(waitingArgs);
  assert.equal(waiting.result.resultType, 'input_required');
  await leave(readers[0]);
  const stopped = await stops();
  assert.equal(stopped.length, 1);

  await migrate();
  await restart();
  assert.deepEqual(await people(), before);
  assert.deepEqual(await stops(), stopped);
  assert.deepEqual(await standing(), { 'left@example.test': 'unsubscribed', 'stays@example.test': 'subscribed', 'told@example.test': 'subscribed' });
  // The same Business access still collects the earlier answer, and the waiting request takes its yes.
  const again = await change(doneArgs);
  await works(again);
  assert.deepEqual(again.result.structuredContent, collected.result.structuredContent);
  assert.equal((await c.decideApproval(waiting)).body.approval.state, 'executed');
  await works(change(waitingArgs));
  const key = await owner.make('Reader', 'look');
  const reads = async () => (await key.call('mango.outside.list', { since: new Date(Date.now() - 3600000).toISOString() })).status;
  const later = zone('Asia/Tokyo'), held = await change(later);
  assert.equal(held.result.resultType, 'input_required');
  // What people said to another tool, for a reader and for somebody Mango never met.
  const taken = await c.tool('mango.stops.take', { stops: [readers[1], 'stranger@example.test'].map(email => ({ email, at: new Date().toISOString(), said_to: 'Another tool' })), idempotency_key: randomUUID() });
  if (taken.result?.resultType === 'input_required') assert.equal((await c.decideApproval(taken)).body.approval.state, 'executed');
  else await works(taken);
  const nobody = { 'left@example.test': 'unsubscribed', 'stays@example.test': 'subscribed', 'stranger@example.test': 'unsubscribed', 'told@example.test': 'unsubscribed' };
  const all = await stops();
  assert.deepEqual([all.length, await standing()], [3, nobody]);

  // The way back keeps the store. The published Worker admits no own key and still lets the Business agent in.
  await returnTo(previous);
  assert.equal(await reads(), 401);
  assert.deepEqual(await people(), before);
  await works(change(waitingArgs));
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed');
  await works(change(later));
  // Every stop holds there too, and one recorded there holds after the return.
  assert.deepEqual([await stops(), await standing()], [all, nobody]);
  const known = email => c.tool('mango.subscribers.status', { email });
  for (const email of [readers[0], readers[1], 'stranger@example.test']) {
    const answer = await known(email);
    await works(answer);
    assert.equal(answer.result.structuredContent.subscription.state, 'stopped');
  }
  await leave(readers[2]);

  await restart();
  assert.deepEqual(await people(), before);
  assert.deepEqual([(await stops()).length, await standing()], [4, { ...nobody, 'stays@example.test': 'unsubscribed' }]);
  await works(change(later));
  // The key's policy asks for standard reads too. It is admitted again.
  assert.notEqual(await reads(), 401);
});
