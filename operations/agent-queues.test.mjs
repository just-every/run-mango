import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { accessToken, autonomousPolicy } from '../src/vendor/base/agent-door/conformance/crypto.mjs';
import { reviewPages } from '../src/vendor/base/agent-door/conformance/review-pages.mjs';
import { otherPeople, queueInstallation } from './fixtures/agent-queues.mjs';
import { checkSignedOpen } from './fixtures/own-keys-journeys.mjs';

const queues = ['approvals', 'reviews'];
const api = queue => '/agents/api/' + queue;
const ids = rows => rows.map(row => row.id);

async function checkDiscovery(c) {
  const list = async scope => {
    const { result } = await c.mcp('tools/list', {}, { token: await accessToken(c, { scope }) });
    assert.equal(result.cacheScope, 'private');
    return result.tools.map(tool => tool.name).sort();
  };
  assert.deepEqual(await list('campaigns:send'), ['mango.issues.schedule']);
  assert.deepEqual(await list('campaigns:write'), ['mango.issues.discard', 'mango.issues.draft', 'mango.switchon.load', 'mango.switchon.record']);
  assert.deepEqual(await list('campaigns:cancel'), ['mango.issues.cancel']);
  assert.deepEqual(await list('reports:eligibility'), ['mango.issues.eligibility']);
  const denied = await c.tool('mango.issues.schedule', {}, { token: await accessToken(c, { scope: 'campaigns:write' }) });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.data.code, 'insufficient_scope');
}

async function dashboard(c, path, expected) {
  const response = await c.personRequest(path);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.ok(!html.includes('hidden-'));
  for (const queue of queues) {
    const pattern = new RegExp('data-' + queue.slice(0, -1) + '-id="([^"]+)"', 'g');
    assert.deepEqual(Array.from(html.matchAll(pattern), m => m[1]), expected[queue]);
  }
  return html;
}

function follow(html, label, positions) {
  const href = new RegExp('href="(/agents[^"]*)">' + label + '</a>').exec(html)?.[1];
  assert.ok(href, label);
  const url = new URL(href.replaceAll('&amp;', '&'), 'https://example.invalid');
  assert.equal(url.pathname, '/agents');
  assert.deepEqual(Object.fromEntries(url.searchParams), positions);
  return url.pathname + url.search;
}

async function older(c, queue, path) {
  const response = await c.personRequest(path);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { [queue]: [] });
  const link = response.headers.get('link');
  const next = /^<([^>]+)>; rel="next"$/.exec(link)?.[1];
  assert.ok(next?.startsWith(api(queue) + '?after='));
  const after = next.split('=')[1];
  assert.match(after, /^[1-9]\d*$/);
  const unsigned = await c.request(next);
  assert.equal(unsigned.status, 401);
  assert.deepEqual(await unsigned.json(), { code: 'unauthenticated' });
  return { next, after };
}

test('the owner can reach and decide older agent work past two private windows in each queue', async t => {
  await checkSignedOpen(t);
  const { protocol: c, database, restart, stop } = await queueInstallation(t);
  const draft = async (subject, disposition) => {
    const answer = await c.tool('mango.issues.draft', {
      subject, body_html: '<p>Unsent draft.</p>', idempotency_key: randomUUID(),
    }, { token: await accessToken(c, { scope: 'campaigns:write' }) });
    assert.equal(answer.decision.disposition, disposition);
    return answer.result._meta['com.runeditrun/' + disposition].id;
  };
  await c.adopt({ ...autonomousPolicy(), reviewers: ['role:owner'], rules: [{ id: 'check', class: '*', do: 'review' }] });
  await checkDiscovery(c);
  const review = await draft('Review me', 'review');
  const stopReview = await draft('Still open', 'review');
  await c.adopt({ ...autonomousPolicy(), rules: [
    { id: 'sign', class: '*', do: 'approval', approver: ['role:owner'], wait: 'PT1H' },
  ] });
  const approve = await draft('Sign this one', 'approval');
  const changed = await draft('Policy changes', 'approval');
  const stopApproval = await draft('Business stops', 'approval');
  const db = await database();
  await otherPeople(db, 'approvals', approve);
  await otherPeople(db, 'reviews', review);

  const expected = { approvals: [stopApproval, changed, approve], reviews: [stopReview, review] };
  const visible = { approvals: [], reviews: [] };
  const paths = { approvals: api('approvals'), reviews: api('reviews') };
  const positions = {};
  let arrival;
  let page = await dashboard(c, '/agents', visible);
  for (let window = 1; window <= 2; window++) {
    for (const queue of queues) {
      const { next, after } = await older(c, queue, paths[queue]);
      const name = queue + 'After';
      if (window === 2) {
        assert.ok(Number(after) < Number(positions[name]));
        visible[queue] = expected[queue];
      }
      positions[name] = after;
      paths[queue] = next;
      page = await dashboard(c, follow(page, 'Older ' + queue, positions), visible);
    }
    if (window === 1) {
      // A new head must not shift a continuation or duplicate the last item.
      arrival = await draft('New arrival', 'approval');
      await restart();
    }
  }
  const last = async queue => {
    const response = await c.personRequest(paths[queue]);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('link'), null);
    const body = await response.json();
    assert.deepEqual(Object.keys(body), [queue]);
    assert.ok(!JSON.stringify(body).includes('hidden-'));
    return body[queue];
  };
  const approvals = await last('approvals');
  assert.deepEqual(ids(approvals), expected.approvals);
  assert.deepEqual(ids(await last('reviews')), expected.reviews);
  assert.deepEqual(ids(await reviewPages(c, { verify: true })), expected.reviews);
  assert.deepEqual(c.points.filter(point => !point.ok).map(point => point.id), []);
  assert.ok(!/>Older (approvals|reviews)</.test(page));
  const resetReviews = follow(page, 'Newest reviews', { approvalsAfter: positions.approvalsAfter });
  await dashboard(c, resetReviews, { approvals: expected.approvals, reviews: [] });
  const resetApprovals = follow(page, 'Newest approvals', { reviewsAfter: positions.reviewsAfter });
  await dashboard(c, resetApprovals, { approvals: [arrival], reviews: expected.reviews });

  for (const queue of queues) {
    for (const path of [api(queue) + '?after=1&after=2', '/agents?' + queue + 'After=0']) {
      const response = await c.personRequest(path);
      assert.equal(response.status, 400);
      await response.body.cancel();
    }
  }
  const post = async (path, body, status = 200) => {
    const response = await c.personRequest(path, { method: 'POST', body: JSON.stringify(body) });
    assert.equal(response.status, status);
    return response.json();
  };
  const mark = (id, status) => post(api('reviews') + '/' + id + '/reviewed', {}, status);
  const evidence = ({ revision, summary_sha256 }) => ({ revision, summary_sha256 });
  const decide = (id, body, status) => post(api('approvals') + '/' + id + '/approve', body, status);
  const [stopped, stale, target] = approvals.map(evidence);
  await mark('hidden-1', 403);
  await decide('hidden-1', target, 403);
  const detail = await c.personRequest('/agents/approvals/' + approve);
  assert.equal(detail.status, 200);
  const form = await detail.text();
  assert.ok(form.includes('action="' + api('approvals') + '/' + approve + '/approve"'));
  assert.ok(form.includes('name="revision" value="' + target.revision + '"'));
  assert.ok(form.includes('value="' + target.summary_sha256 + '"'));
  assert.ok(page.includes('action="' + api('reviews') + '/' + review + '/reviewed"'));
  assert.equal((await decide(approve, { ...target, revision: 0 }, 409)).code, 'revision_conflict');
  assert.equal((await decide(approve, stale, 409)).code, 'approval_summary_mismatch');
  assert.equal((await decide(approve, target)).approval.state, 'executed');
  assert.equal((await decide(approve, target)).approval.approvals.length, 1);
  assert.equal((await mark(review)).review.state, 'reviewed');

  // A yes is decided again under the policy in force: one that now forbids the act stops it.
  await c.adopt({ ...autonomousPolicy(), rules: [{ id: 'deny', class: '*', do: 'blocked' }] });
  const refused = (await decide(changed, stale)).approval;
  assert.equal(refused.state, 'refused');
  assert.equal(refused.code, 'policy_blocked');
  await c.adopt(autonomousPolicy());
  await restart();
  assert.deepEqual((await last('reviews')).map(row => row.state), ['open', 'reviewed']);
  assert.deepEqual((await last('approvals')).map(row => row.state), ['pending', 'refused', 'executed']);
  const reader = { token: await accessToken(c, { scope: 'setup:read' }) };
  const list = () => c.mcp('tools/list', {}, reader);
  const read = () => c.tool('mango.setup.status', {}, reader);
  assert.deepEqual((await list()).result.tools.map(tool => tool.name), ['mango.setup.status']);
  assert.equal((await read()).result.structuredContent.ownerClaimed, true);
  await stop();
  assert.equal((await list()).status, 401);
  assert.equal((await read()).status, 401);
  await mark(stopReview, 403);
  await decide(stopApproval, stopped, 403);
  await restart();
  assert.deepEqual(await last('reviews'), []);
  // The native sponsor retains read access, but the Business role cannot decide.
  assert.deepEqual(ids(await last('approvals')), expected.approvals);
  await mark(stopReview, 403);
  await decide(stopApproval, stopped, 403);
  assert.equal((await c.mcp('tools/list')).status, 401);
  assert.equal((await list()).status, 401);
  assert.equal((await read()).status, 401);
  const retained = await database();
  const written = await retained.prepare('SELECT email_subject, state FROM campaign_revisions ORDER BY email_subject').all();
  const saved = ['Review me', 'Sign this one', 'Still open'];
  assert.deepEqual(written.results, saved.map(email_subject => ({ email_subject, state: 'draft' })));
  for (const queue of queues) {
    const row = await retained.prepare(`SELECT count(*) n FROM agent_door_${queue}
      WHERE id LIKE 'hidden-%' AND ${queue === 'approvals'
        ? "state='refused' AND json_extract(result,'$.code')='sponsor_unavailable' AND json_extract(saved,'$.businessAuthority') IS NULL"
        : "state='open' AND version=0"}`).first();
    assert.equal(row.n, 400);
  }
});
