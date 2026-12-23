import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessToken, autonomousPolicy, policyEnvelope } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { errorCode } from '../src/vendor/base/agent-door/conformance/protocol.mjs';
import { CORE_CAPABILITIES, createAgentDoor, operatorAuthPeople } from '../src/vendor/base/agent-door/index.ts';
import { setupStatus } from '../src/core/features/agent-door/setup-status.ts';
import { checkPolicyInputs } from './agent-policy-input.mjs';
import { queueInstallation } from './fixtures/agent-queues.mjs';

const schedule = 'mango.issues.schedule', delegate = 'mango.issues.delegate';
const write = 'mango.issues.draft', status = 'mango.setup.status';
const notifications = { toolsListChanged: true };

test('the built Worker rechecks owner choices and the sponsor of the same Business credential', async t => {
  const { protocol: c, database, restart } = await queueInstallation(t);
  await c.adopt(autonomousPolicy());
  const grant = async scope => ({ token: await accessToken(c, { scope }) });
  const send = await grant('campaigns:send');
  const delegated = await grant('campaigns:delegate');
  const both = await grant('campaigns:send campaigns:delegate setup:read');
  const list = async credential => {
    const { result, status } = await c.mcp('tools/list', {}, credential);
    assert.equal(status, 200);
    assert.equal(result.cacheScope, 'private');
    return result.tools.map(tool => tool.name);
  };
  const put = async (path, body) => {
    const response = await c.personRequest(path, { method: 'PUT', body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const settings = '/api/settings/campaign-approval';
  assert.deepEqual(await c.personJson(settings), {
    enabled: false, delegation: { id: 'disabled', subjectTests: false, retrospective: false },
  });
  const choice = async (subjectTests, retrospective) => {
    const { delegation } = await c.personJson(settings);
    return put(settings, { expectedId: delegation.id, delegation: { subjectTests, retrospective } });
  };
  const draft = await c.tool(write, { subject: 'Unsent', body_html: '<p>Draft</p>', audience_id: 'newsletter',
    send_at: new Date(Date.now() + 86400000).toISOString().slice(0, 10) + 'T10:00', idempotency_key: crypto.randomUUID() }, await grant('campaigns:write'));
  const { campaign_id, revision_id, saved_at, review_digest, delegation_id } = draft.result.structuredContent;
  const args = { campaign_id, revision_id, saved_at, review_digest, audience_id: 'newsletter', delegation_id,
    idempotency_key: crypto.randomUUID() };
  const records = async () => (await (await database()).prepare(`SELECT
    (SELECT count(*) FROM agent_door_audit) decisions, (SELECT count(*) FROM lifecycle_audit_entries) changes,
    (SELECT count(*) FROM campaign_approval_requests) commitments, (SELECT count(*) FROM recipient_steps) steps`).first());
  const saved = await records();
  assert.deepEqual(await list(send), [schedule]);
  assert.deepEqual(await list(delegated), []);
  assert.deepEqual(await list(both), [schedule, status]);
  assert.deepEqual(await records(), saved);
  const unavailable = await c.tool(delegate, args, delegated);
  assert.deepEqual(unavailable.result.structuredContent.blockers, ['delegation_disabled']);
  const denied = await c.tool(delegate, args, send);
  assert.equal(denied.status, 403);
  assert.equal(errorCode(denied), 'insufficient_scope');
  assert.equal((await c.tool(schedule, {}, delegated)).status, 403);
  assert.equal((await c.mcp('server/discover', {}, both)).result.capabilities.tools.listChanged, false);
  assert.equal(errorCode(await c.mcp('subscriptions/listen', { notifications }, both)), 'capability_not_declared');

  await choice(true, false);
  assert.deepEqual(await list(delegated), [delegate]);
  assert.deepEqual(await list(both), [delegate, schedule, status]);
  assert.deepEqual(await list(send), [schedule]);
  await put(settings, { enabled: true });
  assert.deepEqual(await list(both), [status]);
  await restart();
  assert.deepEqual(await list(both), [status]);
  await put(settings, { enabled: false });
  await choice(false, true);
  assert.deepEqual(await list(both), [delegate, schedule, status]);
  await choice(false, false);
  assert.deepEqual(await list(both), [schedule, status]);
  const setup = (await c.tool(status, {}, both)).result.structuredContent;
  assert.equal(setup.ownerClaimed, true);
  // With no provider the agent learns what is stopped, what to ask for and what to settle before the first signup.
  assert.equal(setup.mail.newsletters, 'blocked');
  assert.equal(setup.mail.signup_confirmations, 'blocked');
  const provider = setup.mail.missing.find(item => item.needs === 'mail_provider');
  // An agent cannot publish a signup page while mail is off, so the page is never called ready.
  assert.equal(setup.mail.signup_pages, 'blocked');
  assert.equal(setup.mail.signup_form.state, 'closed');
  assert.deepEqual(provider.stops, ['signup_pages', 'signup_confirmations', 'newsletters']);
  assert.match(provider.ask_owner, /SendGrid or Resend/);
  assert.match(setup.mail.before_first_signup, /Settings → Sender identity/);

  const trace = await grant('confirmations:trace');
  assert.deepEqual(await list(await grant('confirmations:read')), ['mango.subscribers.confirmation']);
  assert.deepEqual(await list(trace), ['mango.subscribers.trace']);
  const [tool] = (await c.mcp('tools/list', {}, trace)).result.tools;
  assert.deepEqual(tool._meta['com.runeditrun/classes'], ['sensitive']);
  assert.equal(tool.annotations.readOnlyHint, true);
  assert.deepEqual(tool.inputSchema.required, ['form_receipt', 'embedded']);
  assert.match(tool.description, /formReceipt/);
  assert.match((await c.mcp('server/discover', {}, trace)).result.instructions, /mango\.subscribers\.trace.*confirmations:trace/);
  const reporting = await grant('reports:read');
  const report = 'mango.newsletter.report';
  const history = () => c.tool(report, { campaign_id, history_only: true }, reporting);
  assert.deepEqual(await list(reporting), [report]);
  assert.deepEqual((await history()).result.structuredContent.revision_history.rows, []);

  // Keep an independent active owner so Mango can demote the sponsor without
  // violating its final-owner protection. The Business and token stay fixed.
  const db = await database();
  const { owner_id } = await db.prepare('SELECT owner_id FROM operator_role_settings').first();
  await db.batch([
    db.prepare(`INSERT INTO oa_operators(id,email,display_name,role,status,created_at)
      VALUES('second','second@example.test','Second','owner','active',?)`).bind(Date.now()),
    db.prepare(`INSERT INTO operators(id,email,display_name,created_at,updated_at)
      SELECT id,email,display_name,created_at,created_at FROM oa_operators WHERE id='second'`),
  ]);
  await put('/api/operators/second/role', { role: 'owner' });
  const { delegation } = await c.personJson(settings);
  await put('/api/operators/' + owner_id + '/role', { role: 'analyst' });
  const deniedChange = await c.personRequest(settings, { method: 'PUT', body: JSON.stringify({
    expectedId: delegation.id, delegation: { subjectTests: true, retrospective: true },
  }) });
  assert.equal(deniedChange.status, 403);
  for (let i = 0; i < 2; i++) {
    if (i) await restart();
    assert.equal((await c.mcp('tools/list', {}, both)).status, 401);
    assert.equal((await c.tool(status, {}, both)).status, 401);
    assert.equal((await history()).status, 401);
    assert.equal((await c.mcp('tools/list', {}, trace)).status, 401);
  }
  assert.equal((await records()).commitments, 0);
  assert.equal((await records()).steps, 0);
  await checkSettingsAndPause(t);
  await checkPolicyInputs(t);
});

// Mango declares only core capabilities. Exercise the recorded module's SSE
// path separately, with a real Business principal and the same local D1.
test('a subscribing door notifies on filtered changes and narrower grants, and closes on Stop', async t => {
  const { protocol: c, database, trust, stop } = await queueInstallation(t);
  await c.adopt(autonomousPolicy());
  const db = await database();
  let visible = true, scopes = ['setup:read', 'events:read'];
  const door = createAgentDoor({
    seed: 'mango', name: 'Synthetic', specialist: 'marketing', origin: c.origin, db, trust,
    tools: [setupStatus(async () => ({}), { time_zone: 'Europe/Dublin', chosen_by_owner: true, ask_owner: null })], capabilities: [...CORE_CAPABILITIES, 'events', 'subscriptions'],
    people: operatorAuthPeople({ db, session: async () => null }),
    currentScopes: () => scopes,
    filterTools: (_caller, names) => names.filter(name => visible || name !== status),
  });
  const token = await accessToken(c, { scope: scopes.join(' ') });
  const request = (method, params = {}) => door.handle(new Request(c.origin + '/mcp', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  }));
  const names = async () => (await (await request('tools/list')).json()).result.tools.map(tool => tool.name);
  const events = 'mango.events.list';
  assert.deepEqual(await names(), [events, status]);
  const response = await request('subscriptions/listen', { notifications });
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const stream = response.body.getReader();
  const timer = setTimeout(() => stream.cancel(), 15000);
  const next = async () => {
    const { value, done } = await stream.read();
    assert.equal(done, false);
    return JSON.parse(new TextDecoder().decode(value).slice('data: '.length));
  };
  try {
    assert.equal((await next()).method, 'notifications/subscriptions/acknowledged');
    visible = false;
    assert.equal((await next()).method, 'notifications/tools/list_changed');
    assert.deepEqual(await names(), [events]);
    scopes = ['setup:read'];
    assert.equal((await next()).method, 'notifications/tools/list_changed');
    assert.deepEqual(await names(), []);
    assert.equal((await request('tools/call', { name: events, arguments: {} })).status, 403);
    await stop();
    assert.equal((await next()).result.resultType, 'complete');
    assert.equal((await stream.read()).done, true);
  } finally {
    clearTimeout(timer);
    await stream.cancel();
  }
});

// Signed settings constrain even the first policy and retained mismatches close reads and writes. Use a fresh installation.
async function checkSettingsAndPause(t) {
  const { protocol: c, database, mismatchedSettings, applySettings } = await queueInstallation(t);
  const post = async context => {
    const { policy } = await policyEnvelope(context, autonomousPolicy());
    const response = await c.request('/api/rer/agent-policy', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ policy }),
    });
    assert.equal(response.status, 409);
    assert.equal((await response.json()).code, 'policy_stale');
  };
  const head = async () => (await c.personJson('/agents/api/policy/head')).head;
  await post({ ...c, business: crypto.randomUUID() });
  assert.equal(await head(), null);
  await c.adopt(autonomousPolicy());
  const current = await head();
  const issue = () => ({ subject: 'Local bulletin', body_html: '<p>Local</p>', idempotency_key: crypto.randomUUID() });
  const draft = write, receipt = 'com.runeditrun/receipt';
  const args = issue();
  const saved = await c.tool(draft, args);
  assert.equal(saved.result.structuredContent.saved, true);
  const report = () => c.tool('mango.newsletter.report', {});
  assert.equal((await report()).result.structuredContent.issue_total, 1);
  await mismatchedSettings(2);
  await post(c);
  assert.deepEqual(await head(), current);
  for (const denied of [await report(), await c.mcp('tools/list', {}), await c.tool(draft, issue()), await c.tool(draft, args)]) {
    assert.equal(denied.status, 401);
    assert.ok(!JSON.stringify(denied.body).includes('issue_total'));
    assert.equal(denied.result?._meta?.[receipt], undefined);
  }
  await applySettings(3);
  assert.equal((await report()).result.structuredContent.issue_total, 1);
  assert.deepEqual((await c.tool(draft, args)).result.structuredContent, saved.result.structuredContent);
  const db = await database();
  assert.equal(await db.prepare('SELECT count(*) n FROM campaigns').first('n'), 1);

  // Make Pause visible after a successful report, in its final audit write.
  await db.prepare(`CREATE TRIGGER pause_at_return AFTER UPDATE ON agent_door_audit
    WHEN json_extract(NEW.row,'$.tool')='mango.newsletter.report' AND json_extract(NEW.row,'$.outcome')='done'
    BEGIN UPDATE agent_door_state SET local_paused=1 WHERE id=1; END`).run();
  const paused = await report();
  assert.equal(errorCode(paused), 'agents_paused');
  assert.equal(paused.result?.structuredContent, undefined);
  assert.ok(!/issue_total|contacts_by_status|Local bulletin|com.runeditrun\/receipt/.test(JSON.stringify(paused.body)));
  await db.prepare('DROP TRIGGER pause_at_return').run();
  assert.equal(errorCode(await report()), 'agents_paused');
  assert.equal((await c.personRequest('/agents/api/pause', { method: 'POST', body: '{"paused":false}' })).status, 200);
  assert.equal((await report()).result.structuredContent.issue_total, 1);
}
