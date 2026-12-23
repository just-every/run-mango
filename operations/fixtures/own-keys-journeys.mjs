import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { heldPolicy } from '../../src/vendor/base/agent-door/conformance/crypto.mjs';
import { errorCode } from '../../src/vendor/base/agent-door/conformance/protocol.mjs';
import { queueInstallation } from './agent-queues.mjs';
import { ownKeys } from './own-keys.mjs';

const hour = 3600000;
const signup = email => ({ email, how: 'email', came_from: 'reply', words: 'Please add me', idempotency_key: randomUUID() });
const ok = answer => {
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.equal(answer.result?.isError, false, JSON.stringify(answer.body));
  return answer.result.structuredContent;
};

/** An owner without a Business or mail makes keys for their own agents and stops one. */
export async function checkOwnKeys(t) {
  const { protocol: c, database, destinationHash } = await queueInstallation(t, { localPolicy: true });
  const owner = ownKeys(c), db = await database();
  const look = await owner.make('Reader', 'look'), work = await owner.make('Writer', 'work');
  const tools = async key => (await c.mcp('tools/list', {}, { token: key.token })).result.tools;
  const seen = await tools(look), used = await tools(work);
  assert.ok(seen.length && seen.every(tool => tool.annotations.readOnlyHint === true));
  assert.ok(used.some(tool => tool.annotations.readOnlyHint === false));
  for (const key of [look, work]) ok(await key.call('mango.setup.status'));
  // Every tool the keys open is one the owner may leave to an agent without a Business.
  const zone = { time_zone: 'Australia/Brisbane', idempotency_key: randomUUID() };
  const refused = await look.call('mango.settings.time_zone', zone);
  assert.equal(refused.status, 403);
  assert.equal(errorCode(refused), 'insufficient_scope');
  ok(await work.call('mango.settings.time_zone', zone));
  // Both keys read who said stop. Only the one that works takes a stop from another tool.
  const said = { email: 'other.tool@example.test', at: '2026-01-05T10:00:00.000Z', said_to: 'Another tool' };
  const take = { stops: [said], idempotency_key: randomUUID() };
  assert.equal(errorCode(await look.call('mango.stops.take', take)), 'insufficient_scope');
  assert.equal(ok(await work.call('mango.stops.take', take)).taken, 1);
  for (const key of [look, work]) assert.deepEqual(ok(await key.call('mango.stops.read')).stops, [said]);

  const pending = await work.call('mango.subscribers.signup', signup('asked@example.test'));
  assert.equal(pending.result.resultType, 'input_required');
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
  const waiting = await work.call('mango.subscribers.signup', signup('stopped@example.test'));
  assert.equal(waiting.result.resultType, 'input_required');

  for (const token of ['rerk_' + '0'.repeat(64), 'rerk_made-up']) {
    assert.equal((await c.tool('mango.setup.status', {}, { token })).status, 401);
  }
  assert.equal((await owner.post('/agents/api/pause', { paused: true })).status, 200);
  assert.equal(errorCode(await work.call('mango.setup.status')), 'agents_paused');
  assert.equal((await owner.post('/agents/api/pause', { paused: false })).status, 200);
  ok(await work.call('mango.setup.status'));

  await outside(work);
  await owner.stop(work);
  assert.deepEqual(await owner.states(), { Reader: 'active', Writer: 'stopped' });
  assert.equal((await work.call('mango.setup.status')).status, 401);
  ok(await look.call('mango.setup.status'));
  // A stopped key leaves nothing behind that can still run.
  assert.notEqual((await c.decideApproval(waiting).catch(() => null))?.body.approval?.state, 'executed');

  // What people outside did here, with ids and times only.
  async function outside(key) {
    const start = Math.floor(Date.now() / hour) * hour - 6 * hour;
    const list = async since => ok(await key.call('mango.outside.list', { since: new Date(since).toISOString() }));
    assert.deepEqual(await list(start), { events: [], more: false });
    const person = async (id, method, at) => {
      const email = id + '@example.test';
      await db.batch([
        db.prepare("INSERT INTO contacts(id,email,display_name,email_status,sms_status,created_at,updated_at) VALUES (?,?,'Private Reader','subscribed','non-subscribed',?,?)").bind(id, email, at, at),
        db.prepare(`INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,message_category,frequency_disclosure,
          destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
          VALUES (?,?,'email',?,'Orchard','Bulletin','weekly','US',?,'private-source','private-text','v1',?,1,?,?,?)`).bind(id, id, email, method, at, at, at, at),
      ]);
    };
    await person('joined', 'hosted-signup-form', start + 60000);
    await person('imported', 'import', start + 60000);
    await db.prepare("INSERT INTO contact_history VALUES ('wish','joined','subscriber-preferences',?,?,?,?)")
      .bind(JSON.stringify({ source: 'Subscriber preference center' }), start + hour, start + hour, start + hour).run();
    // One letter, thousands of stops: one event for the hour, and one cheap read.
    const stopped = start + 2 * hour, thousands = 5000;
    await db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<${thousands})
      INSERT INTO surviving_opt_outs SELECT 'stop-'||n,'hash-'||n,'email','recipient-unsubscribe',?1+n,?1+n,?1+n FROM seq`).bind(stopped).run();
    await db.prepare("INSERT INTO surviving_opt_outs VALUES ('by-operator',?,'email','operator-opt-out',?,?,?)")
      .bind(destinationHash('imported@example.test'), start + 3 * hour, start + 3 * hour, start + 3 * hour).run();
    const { events, more } = await list(start);
    assert.equal(more, false);
    assert.deepEqual(events.map(event => [event.kind, event.at, event.waits]), [
      ['signed_up', new Date(start + 60000).toISOString(), false],
      ['changed', new Date(start + hour).toISOString(), false],
      ['asked_to_stop', new Date(stopped + 1).toISOString(), false],
    ]);
    assert.ok(!/@|Private|private|hash-|Orchard/.test(JSON.stringify(events)));
    // A later look names the same hour in the same way, and each event opens.
    assert.equal((await list(stopped)).events[0].id, events[2].id);
    assert.equal(events[2].open.tool, 'mango.subscribers.left');
    for (const { open } of events) ok(await key.call(open.tool, open.args));
    const [walk] = await meter(db, start);
    assert.ok(walk.meta.rows_read < 100, 'thousands of stops read ' + walk.meta.rows_read + ' rows');
  }
}

// The rows one look at the stops reads, with the condition of the index in migration 0144.
async function meter(db, start) {
  const next = from => `(SELECT e.occurred_at FROM surviving_opt_outs e WHERE e.channel='email' AND e.reason IN ('recipient-unsubscribe','preference-unsubscribe','provider-unsubscribe','unsubscribe','complained','complaint') AND e.occurred_at>=${from} ORDER BY e.occurred_at LIMIT 1)`;
  return db.batch([db.prepare(`WITH RECURSIVE hours(at) AS (SELECT ${next('?1')} UNION ALL SELECT ${next(`(hours.at/${hour}+1)*${hour}`)} FROM hours WHERE hours.at IS NOT NULL LIMIT 101)
    SELECT at FROM hours`).bind(start)]);
}

/** A paired owner decides and makes keys only after a signed Open from the Business. */
export async function checkSignedOpen(t) {
  const { protocol: c, claimed } = await queueInstallation(t);
  const owner = ownKeys(c), opened = c.person.cookie;
  await c.adopt({ ...heldPolicy(), rules: [{ id: 'ask', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }] });
  const pending = await c.tool('mango.settings.time_zone', { time_zone: 'Australia/Brisbane', idempotency_key: randomUUID() });
  assert.equal(pending.result.resultType, 'input_required');
  // The claim shows who holds the deployment. It reads, and it answers nothing.
  c.person.cookie = claimed;
  assert.equal((await c.personRequest('/agents/api/approvals')).status, 200);
  assert.equal((await c.decideApproval(pending)).status, 403);
  assert.equal((await owner.post('/agents/api/keys', { name: 'Reader', access: 'look', days: 30 })).status, 403);
  c.person.cookie = opened;
  const key = await owner.make('Reader', 'look');
  // The Business policy holds for the owner's own agent too.
  assert.equal((await key.call('mango.setup.status')).result.resultType, 'input_required');
  assert.equal((await c.decideApproval(pending)).body.approval.state, 'executed');
}
