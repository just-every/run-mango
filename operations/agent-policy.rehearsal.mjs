import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { launchOptions } from '../tests/support/browser.mjs';
import { autonomousPolicy, heldPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { queueInstallation } from './fixtures/agent-queues.mjs';

test('rebuilt owner editor sends original JSON to the Worker', async t => {
  const { protocol: c, localOrigin } = await queueInstallation(t, { localPolicy: true });
  const browser = await chromium.launch(launchOptions);
  t.after(() => browser.close());
  const page = await browser.newPage();
  const path = '/agents/api/policy';
  const before = await c.personJson(path);
  await page.context().addCookies(c.person.cookie.split('; ').map(pair => ({
    name: pair.slice(0, pair.indexOf('=')), value: pair.slice(pair.indexOf('=') + 1),
    url: localOrigin.replace('http:', 'https:'), secure: true, httpOnly: true,
  })));
  const response = await page.goto(localOrigin + '/agents');
  assert.equal(response.status(), 200);
  await page.locator('[data-policy-editor] summary').click();
  const policy = autonomousPolicy();
  policy.rules.unshift({ id: 'limit', class: 'money', seed: 'mango', do: 'blocked',
    max_per_day: { amount: 0, currency: 'USD' } });
  for (const amount of ['1e-400', '1.0000000000000000001', '8589934591.9999999', '9,"amou\\u006et":25', '250e-1']) {
    const text = JSON.stringify(policy, null, 2).replace('"amount": 0', '"amount": ' + amount);
    await page.locator('#policy-document').fill(text);
    const saved = page.waitForResponse(r => r.url() === localOrigin + path && r.request().method() === 'PUT');
    await page.getByRole('button', { name: 'Save policy document' }).click();
    const result = await saved;
    assert.deepEqual(result.request().postDataBuffer(), Buffer.from('{"document":' + text + '}'));
    if (amount === '250e-1') {
      assert.equal(result.status(), 200);
      assert.deepEqual((await c.personJson(path)).document, JSON.parse(text));
    } else {
      assert.equal(result.status(), 400);
      assert.deepEqual(await c.personJson(path), before);
    }
  }
});

test('isolated parent and return keep signed policy and completed draft receipt', async t => {
  const previous = process.env.MANGO_PREVIOUS_DIST;
  assert.ok(previous, 'Supply the retained aced7856 dist');
  const { protocol: c, returnTo, restart, database } = await queueInstallation(t);
  const policy = heldPolicy();
  policy.rules = [{ id: 'default', class: '*', do: 'blocked' }, { ...policy.rules[0], seed: 'mango', max_per_day: 1 }];
  await c.adopt(policy);
  const draft = { subject: 'Retained', body_html: '<p>Local</p>', idempotency_key: crypto.randomUUID() };
  const collect = () => c.tool('mango.issues.draft', draft);
  assert.equal((await c.decideApproval(await collect())).body.approval.state, 'executed');
  const original = (await collect()).result;
  const receipt = 'com.runeditrun/receipt';
  assert.ok(original._meta[receipt].id);
  const head = () => c.personJson('/agents/api/policy/head');
  const before = await head();
  assert.ok(before.head.policy_sha256);
  const path = '/api/audience/landing-pages';
  const pages = await c.personJson(path);
  await returnTo(previous, { onlyRead: path });
  assert.deepEqual(await c.personJson(path), pages);
  assert.equal((await c.personRequest('/agents')).status, 503);
  assert.equal((await c.personRequest('/agents/api/policy', { method: 'PUT' })).status, 503);
  assert.equal((await c.request('/api/rer/agent-policy', { method: 'POST' })).status, 503);
  assert.equal((await c.request('/mcp', { method: 'POST' })).status, 503);
  await restart();
  assert.deepEqual(await head(), before);
  const retained = (await collect()).result;
  assert.deepEqual(retained._meta[receipt], original._meta[receipt]);
  assert.deepEqual(retained.structuredContent, original.structuredContent);
  assert.deepEqual(await (await database()).prepare(`SELECT count(*) drafts,
    (SELECT count(*) FROM agent_door_usage) charges FROM campaigns`).first(), { drafts: 1, charges: 1 });
});
