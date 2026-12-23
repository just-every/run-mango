import { expect } from '@playwright/test'
import { error, fresh } from './agent-newsletter'
import { automatic } from './form-journey'

const tool = 'mango.settings.signup_form', scope = 'settings:write'
const allowed = 'https://www.garden.example.test', other = 'https://elsewhere.example.test'
// Stands in for the bot check's script at the size of its real widget. The Worker still verifies the token.
const botCheck = `window.turnstile = { remove() {}, render(element, options) {
  element.innerHTML = '<div style="width:300px;height:65px"></div>'
  setTimeout(() => options.callback(crypto.randomUUID()), 0)
  return 'check'
} }`

/** An agent puts the sign-up form on the company's website with nothing but the door's own answers. */
export async function signupFormOnWebsite(site, page) {
  const read = async () => (await site.tool('mango.setup.status', {}, 'setup:read')).website_form
  const owner = () => site.api('/api/audience/signup')
  // The owner's other form settings must survive every change below.
  const kept = { challengeEnabled: true, popupDismissDays: 9, popupChallengeEnabled: false }
  const save = (frequencyDisclosure: string) => site.api('/api/audience/signup', 'PUT', { frequencyDisclosure, embedOrigins: [], ...kept })
  await save('Occasional newsletters')
  const start = await read()
  expect(start).toMatchObject({ url: site.origin + '/subscribe', embed_code: (await owner()).embed, popup_code: null, allowed_sites: [],
    how_often: 'Occasional newsletters', how_often_is_default: true, consent_text: (await owner()).consentText,
    next: expect.stringMatching(/mango\.settings\.signup_form.*Allowed embed origins/) })

  const denied = await site.call(tool, { allow_sites: [allowed], ...fresh() }, 'setup:read')
  expect(denied.status).toBe(403)
  expect(JSON.stringify(denied.body)).toContain(scope)
  for (const wrong of [allowed + '/newsletter', allowed + '/', 'http://www.garden.example.test', 'www.garden.example.test']) {
    const refused = await site.call(tool, { allow_sites: [wrong], ...fresh() }, scope)
    expect(error(refused)).toBe('invalid_arguments')
    expect(JSON.stringify(refused.result)).toContain(`Pass “${allowed}” instead`)
  }
  for (const args of [{ allow_sites: ['https://*.example.test'] }, {}]) {
    expect(error(await site.call(tool, { ...args, ...fresh() }, scope))).toBe('invalid_arguments')
  }

  // A request that waits for the owner never overwrites what the owner saves meanwhile.
  await site.policy([automatic, { id: 'sign', class: 'live', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
  const pending = await site.call(tool, { allow_sites: [other], ...fresh() }, scope)
  expect(pending.result.resultType).toBe('input_required')
  await save('Every second Friday')
  expect((await site.decide(pending)).body.approval?.state).not.toBe('executed')
  await site.policy([automatic])
  expect(await read()).toMatchObject({ allowed_sites: [], how_often: 'Every second Friday', how_often_is_default: false })

  // A real browser opens a page that holds the returned code. Only the network between the sites is stood in for.
  let code = start.embed_code
  const refusals: string[] = []
  page.on('console', message => { if (/frame-ancestors/i.test(message.text())) refusals.push(message.text()) })
  for (const origin of [allowed, other]) {
    await page.route(origin + '/**', route => route.fulfill({ contentType: 'text/html', body: `<!doctype html><title>Garden</title><body style="margin:0">${code}` }))
  }
  await page.route('https://challenges.cloudflare.com/**', route => route.fulfill({ contentType: 'text/javascript', body: botCheck }))
  await page.route(site.origin + '/**', async route => {
    const request = route.request(), headers = new Headers()
    for (const [name, value] of Object.entries(await request.allHeaders())) if (!/^:|^(?:host|content-length)$/.test(name)) headers.set(name, value as string)
    headers.set('CF-Connecting-IP', '192.0.2.88')
    const response = await site.request(request.url(), { method: request.method(), body: request.postDataBuffer() ?? undefined, headers })
    const answered = Object.fromEntries(response.headers)
    delete answered['content-encoding']
    delete answered['content-length']
    await route.fulfill({ status: response.status, headers: answered, body: Buffer.from(await response.arrayBuffer()) })
  })
  const frame = page.frameLocator('iframe'), email = frame.getByLabel('Email address')
  const button = frame.getByRole('button', { name: 'Request confirmation' })
  const empty = async (origin: string) => {
    const before = refusals.length
    await page.goto(origin + '/')
    await expect.poll(() => refusals.length).toBeGreaterThan(before)
    await expect(email).toHaveCount(0)
  }
  const fill = async () => {
    await email.fill('website@example.test')
    await frame.getByRole('checkbox').check()
    await expect(button).toBeEnabled()
  }
  await empty(allowed)

  const allow = { allow_sites: [allowed], ...fresh() }
  const answer = await site.tool(tool, allow, scope)
  expect(answer).toMatchObject({ previous: { allowed_sites: [], how_often: 'Every second Friday' }, note: `Now allowed to show the form: ${allowed}.`,
    website_form: { allowed_sites: [allowed], popup_code: expect.stringContaining('/subscribe/popup.js') } })
  expect(await site.tool(tool, allow, scope)).toEqual(answer)
  expect(await read()).toEqual(answer.website_form)
  // An issue that links to this website would be stopped, and the agent knows it before it writes one.
  expect((await site.tool('mango.setup.status', {}, 'setup:read')).newsletter_links).toMatchObject({ own_website_missing: [new URL(allowed).hostname], next: expect.stringContaining('ask the owner to allow it') })
  code = answer.website_form.embed_code
  // The whole form, bot check included, fits the frame on the narrowest phone.
  await page.setViewportSize({ width: 320, height: 1000 })
  await page.goto(allowed + '/')
  await fill()
  const fit = await button.evaluate(node => ({ button: node.getBoundingClientRect().bottom, content: document.documentElement.scrollHeight, frame: innerHeight }))
  expect(fit.button).toBeLessThan(fit.frame)
  expect(fit.content).toBeLessThanOrEqual(fit.frame)

  // New words refuse the form that is already open, once, and a reload accepts it.
  const worded = await site.tool(tool, { how_often: 'One letter a month', ...fresh() }, scope)
  expect(worded).toMatchObject({ website_form: { how_often: 'One letter a month', allowed_sites: [allowed] }, note: expect.stringMatching(/refused once.*reload/) })
  await button.click()
  await expect(frame.getByText('The newsletter details changed.', { exact: false })).toBeVisible()
  await page.reload()
  await site.waitForHandoff()
  await fill()
  await button.click()
  await expect(frame.getByRole('status')).toContainText('Request received')
  await empty(other)

  // The owner's page and Activity show the same, and nothing else moved.
  expect(await owner()).toMatchObject({ embed: code, popupEmbed: worded.website_form.popup_code, embedOrigins: [allowed], frequencyDisclosure: 'One letter a month', kioskEnabled: false, ...kept })
  const { entries } = await site.api('/api/activity?action=signup.settings.changed')
  expect(entries.filter(entry => entry.actorType === 'agent').map(entry => entry.detail)).toEqual([
    { frequencyDisclosure: 'One letter a month', embedOrigins: [allowed], previous: { frequencyDisclosure: 'Every second Friday', embedOrigins: [allowed] } },
    { frequencyDisclosure: 'Every second Friday', embedOrigins: [allowed], previous: { frequencyDisclosure: 'Every second Friday', embedOrigins: [] } },
  ])
  expect(await site.tool(tool, { stop_allowing_sites: [allowed], ...fresh() }, scope)).toMatchObject({ website_form: { allowed_sites: [], popup_code: null } })
  await empty(allowed)
}
