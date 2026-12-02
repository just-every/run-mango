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
  // product roles: the new owner opens the desk once the installation has a
  // complete sender identity (deploy's postal address), else native sender setup.
  const workspace = await request(origin + '/app', { headers: { Cookie: cookie }, redirect: 'manual' })
  const admitted = workspace.status === 200 || workspace.status === 303 && workspace.headers.get('location') === '/setup'
  assert.ok(admitted, `owner was not admitted: ${workspace.status} ${workspace.headers.get('location') ?? ''}`)
  await workspace.body?.cancel()
  return response
}
