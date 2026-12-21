import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { heldPolicy, policyEnvelope } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { queueInstallation } from './fixtures/agent-queues.mjs';

const local = '/agents/api/policy', delivery = '/api/rer/agent-policy';
const receipt = 'Rer-Adopted-Policy-Sha256';
const digest = text => createHash('sha256').update(text).digest('hex');
const fields = ['max', 'max_per_day'];
const rejected = ['1e-400', '1.0000000000000000001', '8589934591.9999999', '9,"amou\\u006et":25'];

function source(field, amount) {
  const policy = heldPolicy();
  policy.rules = [policy.rules[0]];
  policy.rules.unshift({ id: 'limit', class: 'money', seed: 'mango', do: 'blocked',
    [field]: { amount: 0, currency: 'USD' } });
  return JSON.stringify(policy).replace('"amount":0', '"amount":' + amount);
}

// Sign the actual text with a revision digest for what ordinary JSON.parse
// would see. A signature or digest mismatch would mask an intake regression.
async function signed(c, text, revision) {
  const { payload, policy } = await policyEnvelope(c, JSON.parse(text), { seq: revision, revision });
  const raw = JSON.stringify(payload).replace(JSON.stringify(payload.document), text);
  const input = policy.split('.')[0] + '.' + Buffer.from(raw).toString('base64url');
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, c.signer.privateKey, Buffer.from(input));
  return input + '.' + Buffer.from(signature).toString('base64url');
}

async function snapshot(db) {
  const tables = ['state', 'events', 'approvals', 'calls', 'usage', 'audit'];
  const rows = await db.batch(tables.map(table => db.prepare('SELECT * FROM agent_door_' + table)));
  return rows.map(row => digest(JSON.stringify(row.results)));
}

// Exercise both modes with independent native sessions and populated D1.
export async function checkPolicyInputs(t) {
  await checkLimits(t, true);
  await checkLimits(t, false);
}

async function checkLimits(t, owner) {
  const { protocol: c, database } = await queueInstallation(t, { localPolicy: owner });
  const db = await database();
  const read = () => c.personJson(owner ? local : local + '/head');
  let revision = 0;
  async function submit(field, amount, valid) {
    const text = source(field, amount);
    const policy = owner ? null : await signed(c, text, revision + 1);
    const response = owner
      ? await c.personRequest(local, { method: 'PUT', body: '{"document":' + text + '}' })
      : await c.request(delivery, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy }) });
    const body = await response.json();
    assert.equal(response.status, valid ? 200 : 400, (owner ? 'owner ' : 'signed ') + field + ' ' + amount + ' ' + body.code);
    if (!valid) {
      assert.equal(body.code, 'policy_document_invalid');
      assert.equal(body.path, '$.rules[0].' + field + '.amount');
      assert.equal(response.headers.has(receipt), false);
      return;
    }
    revision++;
    if (owner) {
      assert.equal(body.revision, revision);
      assert.deepEqual((await read()).document, JSON.parse(text));
    } else {
      assert.deepEqual(body.adopted, { seq: revision, revision });
      assert.equal(response.headers.get(receipt), digest(policy));
      assert.equal((await read()).head.policy_sha256, digest(policy));
      const stored = await db.prepare('SELECT envelope FROM agent_door_state WHERE id=1').first('envelope');
      assert.deepEqual(JSON.parse(stored).document, JSON.parse(text));
    }
  }
  for (const field of fields) {
    await submit(field, '250e-1', true);
    if (!owner) {
      const pending = await c.tool('mango.issues.draft', {
        subject: 'On hold', body_html: '<p>Local</p>', idempotency_key: crypto.randomUUID(),
      });
      assert.equal(pending.result?.resultType, 'input_required');
    }
    const before = await read(), records = await snapshot(db);
    for (const amount of rejected) {
      await submit(field, amount, false);
      assert.deepEqual(await read(), before);
      assert.deepEqual(await snapshot(db), records);
    }
    for (const exact of ['0', '1', '8589934592']) await submit(field, exact, true);
  }
}
