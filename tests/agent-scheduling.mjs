import assert from 'node:assert/strict'

// Registry conformance expects every declared tool. Opt in through the owner
// door on the disposable paired installation. The fixture has no recipients.
export default async function prepare({ phase, request, origin, cookie }) {
  if (phase !== 'autonomous') return {}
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
  return {}
}
