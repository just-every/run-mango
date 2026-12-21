import assert from 'node:assert/strict';
import { test } from 'node:test';
import { heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { revocableAccess } from './fixtures/agent-queues.mjs';
import { site, withheld } from './fixtures/preferences.mjs';

test('isolated 0.5.36 return retains 0127, retirement and the completed draft', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST;
  assert.ok(previous, 'Supply the unmodified 0.5.36 dist');
  const { c, add, call, read, path, database, returnTo, restart } = await site(t);
  const args = await add('private-reader');
  const retired = await revocableAccess(c, 'preferences:read');
  assert.equal((await call(args, retired.grant)).result.structuredContent.preference.state, 'confirmed_subscription');
  await retired.revoke();
  const draft = { subject: 'Retained', body_html: '<p>Local</p>', idempotency_key: crypto.randomUUID() };
  const collect = () => c.tool('mango.issues.draft', draft);
  await c.adopt({ ...heldPolicy(), rules: [{ ...heldPolicy().rules[0], class: 'standard' },
    { id: 'read', class: 'sensitive', do: 'autonomous' }] });
  const pending = await collect();
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const original = (await collect()).result;
  assert.ok(original._meta['com.runeditrun/receipt'].id);
  const flows = '/api/flow-drafts';
  const { starters } = await c.personJson(flows + '/starters');
  const graph = starters.find(item => item.id === 'welcome').graph;
  assert.equal((await c.personRequest(flows, { method: 'POST', body: JSON.stringify(graph) })).status, 201);
  const drafts = await c.personJson(flows);
  assert.deepEqual(drafts.revisions[0].graph, graph);
  const pages = '/api/audience/landing-pages';
  await (await database()).prepare(`INSERT INTO signup_landing_pages VALUES
    ('staff','winter','event','Winter','News','https://example.test/privacy',?,0,1,?,NULL)`)
    .bind('a'.repeat(64), Date.now()).run();
  const before = await c.personJson(pages);
  assert.equal(before.pages[0].published, true);
  await returnTo(previous, { onlyRead: pages });
  assert.deepEqual(await c.personJson(pages), before);
  assert.equal((await c.personRequest(path('private-reader'))).status, 503);
  assert.equal((await call(args)).status, 503);
  assert.equal((await collect()).status, 503);
  assert.equal((await c.personRequest(flows)).status, 503);
  await restart();
  assert.deepEqual(await c.personJson(flows), drafts);
  assert.deepEqual(await c.personJson(pages), before);
  withheld(await call(args, retired.grant), args, 'unauthenticated');
  assert.equal((await read(args)).preference.state, 'confirmed_subscription');
  const saved = (await collect()).result;
  assert.deepEqual(saved.structuredContent, original.structuredContent);
  assert.deepEqual(saved._meta['com.runeditrun/receipt'], original._meta['com.runeditrun/receipt']);
  const db = await database();
  assert.equal(await db.prepare('SELECT count(*) n FROM welcome_runs').first('n'), 0);
  assert.equal(await db.prepare("SELECT count(*) n FROM pragma_table_info('recipient_steps') WHERE name='unsubscribe_method'").first('n'), 1);
  assert.equal(await db.prepare('SELECT count(*) n FROM campaigns').first('n'), 1);
  assert.equal(await db.prepare('SELECT count(*) n FROM signup_form_revisions').first('n'), 0);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
});
