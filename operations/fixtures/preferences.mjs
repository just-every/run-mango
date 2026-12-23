import assert from 'node:assert/strict';
import { accessToken, autonomousPolicy } from '../../src/vendor/base/agent-door/conformance/crypto.mjs';
import { errorCode } from '../../src/vendor/base/agent-door/conformance/protocol.mjs';
import { waitingAnswer } from '../../tests/support/waiting-answer.mjs';
import { queueInstallation } from './agent-queues.mjs';

// What each private read says of itself, whoever it is about.
const kinds = ['subscriber_welcome', 'subscriber_preference', 'signup_confirmation'];

export const name = 'mango.subscribers.preference', scope = 'preferences:read';
export const at = Date.UTC(2026, 8, 1);
export async function site(t, options) {
  const installation = await queueInstallation(t, options);
  const { protocol: c, database } = installation;
  const db = await database();
  await c.adopt(autonomousPolicy());
  const grant = async (changes = {}) => ({ token: await accessToken(c, { scope, ...changes }) });
  const list = async options => (await c.mcp('tools/list', {}, options ?? await grant())).result.tools.map(tool => tool.name);
  assert.deepEqual(await list(), [name]);
  const call = async (args, options = {}) => c.tool(name, args, { ...await grant(), ...options });
  const read = async args => {
    const answer = await call(args);
    assert.equal(answer.result?.isError, false);
    return answer.result.structuredContent;
  };
  const path = (id, evidence = id) => '/api/contacts/' + id + '/preference-reference/' + evidence + '?' +
    new URLSearchParams({ agent_id: c.agentId, client_id: 'rer-agent-conformance', consent: c.consent });
  const pair = async (id, evidence) => {
    const response = await c.personRequest(path(id, evidence));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const { subscriber_ref, list_ref, expires_at } = await response.json();
    assert.ok(Date.parse(expires_at) > Date.now());
    return { subscriber_ref, list_ref };
  };
  const seed = async (id, confirmed = at) => {
    const email = id + '@example.test';
    await db.batch([
      db.prepare(`INSERT INTO contacts(id,email,display_name,email_status,sms_status,created_at,updated_at)
        VALUES (?,?,'Private Reader','subscribed','non-subscribed',?,?)`).bind(id, email, at, at),
      db.prepare(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,created_at,updated_at)
        VALUES (?,?,?,'subscribed',?,?)`).bind(id, id, email, at, at),
      ...['Orchard', 'Garden'].map(sender => db.prepare(`INSERT INTO consent_evidence
        (id,contact_id,channel,destination,brand_or_legal_sender,message_category,frequency_disclosure,
        destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,occurred_at,
        confirmation_required,confirmed_at,created_at,updated_at)
        VALUES (?,?,'email',?,?,'Bulletin','weekly','US','import','private-source','private-text','v1',?,1,?,?,?)`)
        .bind(sender === 'Orchard' ? id : id + '-second', id, email, sender, at, confirmed, at, at)),
    ]);
  };
  const add = async (id, confirmed) => { await seed(id, confirmed); return pair(id); };
  return { ...installation, seed, c, grant, list, call, read, path, pair, add };
}

export function privateFree(value, pair) {
  const json = JSON.stringify(value);
  for (const term of [...Object.values(pair), 'private-reader', 'Private Reader', 'private-source', 'private-text',
    'Orchard', 'Garden', 'Bulletin', 'confirmed_subscription', 'unsubscribed', 'other_restriction', 'suppressionAt',
    'sender_topic', 'email_suppression', 'paused_until', 'as_of', 'email_opt_out', 'mango_reconfirmation',
    'confirmation_required_consent', 'hard-bounce', 'channel_status', new Date(at).toISOString()]) {
    assert.ok(!json.includes(term), 'private field escaped');
  }
}

export function withheld(answer, args, code) {
  privateFree(answer.body, args);
  if (code) assert.equal(errorCode(answer), code);
  else assert.equal(answer.result?.resultType, 'input_required');
  assert.ok(answer.result?.structuredContent === undefined);
  assert.ok(answer.result?._meta?.['com.runeditrun/receipt'] === undefined);
  for (const item of answer.decision?.classes ?? []) assert.deepEqual(item.facts, {});
  // A waiting answer names the facts the policy decided on. For one reader they say which read it is, and nothing about the reader.
  const { facts, rest } = waitingAnswer(answer);
  if (code) assert.equal(facts, undefined);
  else {
    assert.equal(facts.length, 1);
    assert.ok(kinds.includes(facts[0].facts.kind));
    assert.deepEqual(facts, [{ class: 'sensitive', facts: { measure: 1, kind: facts[0].facts.kind } }]);
  }
  assert.ok(!/subscriber_preference|signup_confirmation|com.runeditrun\/receipt|"measure"/.test(JSON.stringify(rest)));
}

export async function checkStores(db, args, tool = name) {
  for (const table of ['audit', 'events', 'reviews', 'approvals', 'calls', 'usage', 'relay']) {
    const rows = (await db.prepare('SELECT * FROM agent_door_' + table).all()).results;
    privateFree(rows, args);
    if (table === 'calls') assert.equal(rows.length, 0);
    if (table === 'audit') assert.ok(rows.some(row => JSON.parse(row.row).tool === tool));
    if (table === 'approvals') {
      assert.ok(rows.length);
      // The door drops a call's arguments once it can no longer run. While it can, no selector is among them.
      for (const row of rows) assert.deepEqual(JSON.parse(row.saved).args ?? {}, {});
    }
    if (table === 'events') {
      const events = rows.map(row => JSON.parse(row.event)).filter(event => event.type.startsWith('approval.'));
      assert.ok(events.length >= 2);
      for (const event of events) assert.deepEqual(event.classes, [{ class: 'sensitive' }]);
    }
  }
}
