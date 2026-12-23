import assert from 'node:assert/strict'

/** People who only ever said stop are kept with their stop, so the company's other tools hear of it. Nobody may be sent
 * anything, and the owner can erase them like anybody else. */
export default async function eraseStoppedStrangers({ request, origin, cookie, database }) {
  const { results } = await (await database('DB')).prepare('SELECT id,email,email_status FROM contacts ORDER BY email').all()
  assert.deepEqual(results.map(({ email, email_status }) => [email, email_status]), [['elsewhere@example.test', 'unsubscribed'], ['never@example.test', 'unsubscribed']])
  const native = async (path, method) => {
    const response = await request(origin + path, { method, headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' } })
    assert.ok(response.ok)
    return (await response.json()).receipt
  }
  for (const { id } of results) {
    let receipt = await native('/api/contacts/' + id, 'DELETE')
    for (let page = 0; receipt.state === 'pending' && page < 500; page++) receipt = await native(`/api/audience/erasures/${receipt.reference}/resume`, 'POST')
    assert.equal(receipt.state, 'complete')
  }
}
