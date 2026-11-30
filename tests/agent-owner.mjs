import assert from 'node:assert/strict'

export default async function initialize({ request, origin, claim, displayName }) {
  const response = await request(origin + claim.path, {
    method: 'POST',
    redirect: 'manual',
    headers: { Origin: origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
    body: JSON.stringify({ token: claim.token, displayName }),
  })
  assert.equal(response.status, 303)
  const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ')
  assert.ok(cookie)
  // The standard app handoff projects the claimed operator into Mango's
  // product roles, then sends the new owner to native sender setup.
  const workspace = await request(origin + '/app', { headers: { Cookie: cookie }, redirect: 'manual' })
  assert.equal(workspace.status, 303)
  assert.equal(workspace.headers.get('location'), '/setup')
  await workspace.body?.cancel()
  return response
}
