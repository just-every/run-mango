import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { queueInstallation } from './fixtures/agent-queues.mjs';
import { ownKeys } from './fixtures/own-keys.mjs';

// One store of a paired installation: the published .46 Worker, this one, .46 again, and this one again.
test('update a paired installation from .46 with its people, waiting approvals and Business access, and go back', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST;
  assert.ok(previous, 'Set MANGO_PREVIOUS_DIST to the unmodified .46 dist');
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
  await c.adopt({ ...heldPolicy(), rules: [{ id: 'all', class: '*', do: 'autonomous' }, { id: 'ask', class: 'standard', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] });
  const doneArgs = zone('Australia/Brisbane'), waitingArgs = zone('Europe/Zurich');
  const done = await change(doneArgs);
  assert.equal((await c.decideApproval(done)).body.approval.state, 'executed');
  const collected = await change(doneArgs);
  await works(collected);
  const waiting = await change(waitingArgs);
  assert.equal(waiting.result.resultType, 'input_required');

  await migrate();
  await restart();
  assert.deepEqual(await people(), before);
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

  // The way back keeps the store. The published Worker admits no own key and still lets the Business agent in.
  await returnTo(previous);
  assert.equal(await reads(), 401);
  assert.deepEqual(await people(), before);
  await works(change(waitingArgs));
  assert.equal((await c.decideApproval(held)).body.approval.state, 'executed');
  await works(change(later));

  await restart();
  assert.deepEqual(await people(), before);
  await works(change(later));
  // The key's policy asks for standard reads too. It is admitted again.
  assert.notEqual(await reads(), 401);
});
