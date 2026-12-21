import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'

// Registry conformance expects every declared tool. Opt in through the owner
// door on the disposable paired installation. The fixture has no recipients.
export default async function prepare({ phase, request, origin, cookie }) {
  const image = await readFile(new URL('./support/campaign-asset-images/synthetic-mango-1.jpg', import.meta.url), 'base64')
  const values = { page: { slug: 'orchard-' + crypto.randomUUID(), image } }
  if (phase !== 'autonomous') return { values }
  const sender = await request(origin + '/api/settings/sender', {
    method: 'PUT', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ displayName: 'Orchard', fromEmail: 'news@example.test', replyToEmail: 'news@example.test',
      physicalAddress: '10 Sample Road, Example, TX 75001' }),
  })
  assert.equal(sender.status, 200)
  await sender.body.cancel()
  const response = await request(origin + '/api/settings/campaign-approval', {
    method: 'PUT', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedId: 'disabled', delegation: { subjectTests: false, retrospective: true } }),
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).delegation.retrospective, true)
  const welcome = await request(origin + '/api/settings/welcome', {
    method: 'PUT', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ expectedId: 'disabled', limits: {
      maxContacts: 2, dailyAttempts: 4, usdCentsPerAttempt: 1, allowClicks: false,
    } }),
  })
  assert.equal(welcome.status, 200)
  return { values }
}
