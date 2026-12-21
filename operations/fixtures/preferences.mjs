import assert from 'node:assert/strict';
import { accessToken, autonomousPolicy } from '../../src/vendor/base/agent-door/conformance/crypto.mjs';
import { queueInstallation } from './agent-queues.mjs';

export const name = 'mango.subscribers.preference', scope = 'preferences:read';
export const at = Date.UTC(2026, 8, 1);
export async function site(t) {
  const installation = await queueInstallation(t);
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
  const path = (id, evidence = id) => '/api/contacts/' + id + '/preference-reference/' + evidence + '?agent_id=' + encodeURIComponent(c.agentId);
  const pair = async (id, evidence) => {
    const response = await c.personRequest(path(id, evidence));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const { subscriber_ref, list_ref, expires_at } = await response.json();
    assert.ok(Date.parse(expires_at) > Date.now());
    return { subscriber_ref, list_ref };
  };
  const add = async (id, confirmed = at) => {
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
    return pair(id);
  };
  return { ...installation, c, grant, list, call, read, path, pair, add };
}

export function privateFree(value, pair) {
  const json = JSON.stringify(value);
  for (const term of [...Object.values(pair), 'private-reader', 'Private Reader', 'private-source', 'private-text',
    'Orchard', 'Bulletin', 'confirmed_subscription', 'unsubscribed', 'other_restriction', 'suppressionAt', 'sender_topic', 'email_suppression', 'paused_until']) {
    assert.ok(!json.includes(term), 'private field escaped');
  }
}
