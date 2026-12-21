import assert from 'node:assert/strict';

export async function choice(site, id = 'private-reader', evidence = id) {
  const { c, path } = site;
  const url = path(id, evidence).replace('preference-reference', 'preference-access');
  const inspect = () => c.personJson(url);
  const { revision, selection, sender, category } = await inspect();
  assert.equal(sender, 'Orchard');
  assert.equal(category, 'Bulletin');
  const post = body => c.personRequest(url, { method: 'POST', body: JSON.stringify(body) });
  const request = decision_id => ({ action: 'continue', selection, revision, decision_id });
  async function enable(decision) {
    const response = await post(request(decision));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /no-store/);
    const { list_ref, subscriber_ref, continued, revision: generation } = await response.json();
    assert.equal(continued, true);
    assert.equal((await inspect()).revision, generation);
    return { args: { list_ref, subscriber_ref }, withdraw: () => post({ action: 'withdraw', revision: generation }) };
  }
  return { url, inspect, post, request, enable };
}
