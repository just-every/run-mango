import assert from 'node:assert/strict';

// What the owner does on /agents/keys, and what an agent does with the key it gets.
export function ownKeys(c) {
  const post = (path, body = {}) => c.personRequest(path, { method: 'POST', body: JSON.stringify(body) });
  return {
    post,
    async make(name, access) {
      const response = await post('/agents/api/keys', { name, access, days: 30 });
      assert.equal(response.status, 201);
      const { key } = await response.json();
      assert.match(key.token, /^rerk_[0-9a-f]{64}$/);
      return { ...key, call: (tool, args = {}, options) => c.tool(tool, args, { token: key.token, ...options }) };
    },
    async stop(key) {
      assert.equal((await post('/agents/api/agents/' + key.agent + '/revoke')).status, 200);
    },
    async states() {
      const { keys } = await c.personJson('/agents/api/keys');
      return Object.fromEntries(keys.map(key => [key.name, key.state]));
    },
  };
}
