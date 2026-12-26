import { resendBindings, resendKey } from '../go-live/resend-bindings.ts'
import challengeEdge from '../agent-challenge.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

// Use the pinned rer conformance host, owner claim and signed Business protocol
// with the built Worker. Only outbound network requests go to the loopback edge.
export async function agentInstallation(edge, webhook, { ownerOnly = false, wrangler, challenge = false, handoffsPerMinute = 120, provider = 'sendgrid', movableClock = false, shop = false } = {}) {
  const root = process.cwd()
  const moved = movableClock ? await (await import('../../operations/fixtures/moved-clock.mjs')).movedClockBuild(root) : undefined
  let ahead = 0
  const now = () => Date.now() + ahead
  const rer = path => import(pathToFileURL(root + '/node_modules/@runeditrun/rer/' + path + '.mjs').href)
  const { serveHosted } = await rer('cli/hosted-output')
  const { ownerKeys, ownerBindings, ownerClaim, bootstrapOwner, ownerSession, hostedRequest } = await rer('cli/hosted-owner')
  const { businessOpenSession, signedOpenBinding } = await rer('cli/hosted-business-open')
  const { verificationSponsors } = await rer('cli/agent-sponsors')
  const { createProtocol } = await rer('modules/agent-door/conformance/protocol')
  const { signJws, seconds, accessToken, autonomousPolicy } = await rer('modules/agent-door/conformance/crypto')
  const surface = JSON.parse(await readFile('agent-surface.json', 'utf8'))
  const claim = JSON.parse(await readFile('rer-setup.json', 'utf8')).steps.find(step => step.type === 'owner-claim')
  const [native] = await verificationSponsors(root, surface.verification)
  const { email, sub } = native
  // Preserve the unchallenged configuration of the other newsletter fixtures.
  if (!challenge) {
    const { TURNSTILE_SITE_KEY, TURNSTILE_SECRET_KEY, ...bindings } = native.bindings
    native.bindings = bindings
  }
  const keys = await ownerKeys(root, native, { email, sub })
  const { issuer, installationId, pair, kid, business } = keys
  const hosted = await serveHosted(root, {
    wrangler: moved?.wrangler ?? wrangler, fixturePreparation: true,
    bindings: {
      ...ownerBindings(keys, { claim, native, email }),
      MAIL_PROVIDER: provider,
      // 'rer': the settings a Business tool gets from mail.sender.
      ...(provider === 'rer' ? { MAIL_FROM: 'mango@relay.example.test', MAIL_RELAY_URL: 'https://relay.example.test/mail',
        MAIL_API_KEY: 'managed-relay-test-key', MAIL_SUBSCRIBE_SITE_KEY: 'go-live-subscribe-site-key' }
        // Removing the original Resend binding leaves a different account configured through the legacy field.
        : provider === 'resend' ? { ...resendBindings(), MAIL_AUTH_FROM: 'news@example.test', MAIL_API_KEY: resendKey, MAIL_PROVIDER_API_KEY: randomUUID() }
        : { ...(provider === 'none' ? {} : { MAIL_AUTH_FROM: 'news@example.test', MAIL_PROVIDER_API_KEY: randomUUID() }),
          MAIL_WEBHOOK_SECRET: webhook.publicKey, MAIL_WEBHOOK_ID: 'go-live-webhook' }),
      MANGO_EMAIL_HANDOFFS_PER_MINUTE: String(handoffsPerMinute), MANGO_ALLOWED_LINK_HOSTS: shop ? 'myshop.com,cdn.shopify.com' : 'shop.example.test',
      ...(shop ? { COMMERCE_STORE_URL: 'https://mango-test.myshopify.com', COMMERCE_API_TOKEN: 'synthetic-store-edge-key',
        COMMERCE_WEBHOOK_SECRET: 'synthetic-store-webhook-key', COMMERCE_EXCLUSIVE_SHOP: 'mango-test.myshopify.com' } : {}),
    },
    async outboundService(req) {
      if (challenge && new URL(req.url).origin === 'https://challenges.cloudflare.com') return challengeEdge.fetch(req)
      const headers = new Headers(req.headers)
      headers.set('x-edge-original-url', req.url)
      for (const name of ['host', 'transfer-encoding', 'connection', 'content-length', 'accept-encoding']) headers.delete(name)
      return fetch(edge.origin, { method: req.method, headers, body: req.body ? await req.arrayBuffer() : undefined, redirect: 'manual' })
    },
  })
  try {
    const send = hostedRequest(hosted), origin = hosted.origin
    // The built Worker answers a signup before it looks at its list and mails. Journeys read the outcome after that work.
    const request = async (url, init) => {
      const response = await send(url, init)
      if (init?.method === 'POST' && response.status === 202 && /^\/(subscribe|join\/[^/]+)$/.test(new URL(url).pathname)) await signupSettled()
      return response
    }
    async function signupSettled() {
      const db = await (await hosted.preparation()).database('DB')
      for (let wait = 0; wait < 400; wait++) {
        const open = await db.prepare(`SELECT 1 FROM oa_limits WHERE key GLOB 'signup-answered:*'
          UNION ALL SELECT 1 FROM audience_signup_requests WHERE status='sending' LIMIT 1`).first()
        if (!open) return
        await new Promise(resolve => setTimeout(resolve, 25))
      }
      assert.fail('A signup was answered and never settled')
    }
    const bootstrap = await bootstrapOwner({ hosted, request, native, claim, keys, email, sub,
      ...await ownerClaim({ claim, hosted, keys, email }) })
    let { cookie } = await ownerSession(bootstrap)
    assert.ok(cookie)
    const { scheduled, queues } = await hosted.preparation()
    // A restarted Worker starts at the real time again.
    const moveClock = async () => {
      if (moved) await (await request(origin + '/__test_clock?ms=' + ahead)).body?.cancel()
    }
    const owner = {
      async close() { try { await hosted.close() } finally { await moved?.remove() } }, request, origin,
      scheduled, queues,
      async reopen({ disconnectMail = false } = {}) { await hosted.rebind(disconnectMail ? ['MAIL_API_KEY'] : []); await moveClock() },
      database: async binding => (await hosted.preparation()).database(binding),
      read: path => request(origin + path, { headers: { Cookie: cookie } }),
      async ownerForm(path, body) {
        return request(origin + path, { method: 'POST', body, headers: { Origin: origin, Cookie: cookie } })
      },
      async api(path, method = 'GET', body) {
        const response = await request(origin + path, { method, body: JSON.stringify(body), headers: {
          Origin: origin, 'CF-Connecting-IP': '192.0.2.61', 'Content-Type': 'application/json',
          ...(path.startsWith('/api/') ? { Cookie: cookie } : {}),
        } })
        assert.ok(response.ok, method + ' ' + path.split('/')[1] + ' HTTP ' + response.status)
        return response.json()
      },
    }
    if (ownerOnly) return owner
    async function pairBusiness(rev, changes = {}) {
      const iat = seconds(now)
      const settings = await signJws(pair.privateKey, kid, 'rer-business-settings+jwt', {
        v: 1, iss: issuer, aud: origin, sub: installationId, business, email, owner_id: sub,
        jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team: null, ...changes,
      })
      const paired = await request(origin + '/api/rer/business-settings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings }),
      })
      assert.equal((await paired.json()).rev, rev)
    }
    await pairBusiness(1)
    const protocol = createProtocol({ fetch(url, init) {
      if (new URL(url).pathname === '/mcp') assert.equal(new Headers(init?.headers).has('Cookie'), false)
      return request(url, init)
    }, origin, surface, signer: { issuer, installationId, kid, privateKey: pair.privateKey },
      person: { email, sub, cookie }, business, consent: randomUUID(), points: [], agentId: randomUUID(), seq: 0, revision: 0, listed: new Map() })
    protocol.now = now
    // The claim shows only who holds the deployment. The owner decides after opening Mango from the Business.
    // A build from before signed Opens asks for none, so the owner opens it after the update.
    let opened = false
    async function openFromBusiness() {
      const binding = opened ? null : await signedOpenBinding(hosted)
      if (!binding) return
      cookie = protocol.person.cookie = await businessOpenSession(hosted, { signer: protocol.signer, ownerId: sub, binding })
      opened = true
    }
    await openFromBusiness()
    // This owner lets customer sends go by name. Without such a rule the door asks before the first of each kind.
    const answered = rules => rules.some(rule => rule.class === 'external') || !rules.some(rule => rule.class === '*' && rule.do === 'autonomous')
      ? rules : [...rules, { id: 'customer-sends', class: 'external', do: 'autonomous' }]
    await protocol.adopt({ ...autonomousPolicy(), rules: answered(autonomousPolicy().rules) })
    // The signed reads the Business makes for the owner's Today.
    async function businessRead(path, type, claims) {
      const iat = seconds(now)
      const pull = await signJws(pair.privateKey, kid, type, { v: 1, iss: issuer, aud: origin, sub: installationId, business, owner: sub,
        jti: randomUUID(), iat, exp: iat + 60, ...claims })
      const response = await request(origin + path, { method: 'POST', body: JSON.stringify({ pull }), headers: { 'Content-Type': 'application/json',
        'Rer-Business-Today': 'v1', 'Rer-Native-Approval-Owner-Authority': 'v1', 'Rer-Native-Approval-Policy-Change': 'v1' } })
      assert.equal(response.status, 200, path + ' HTTP ' + response.status)
      return response.json()
    }
    return {
      today: ({ actor, id, decision }) => businessRead('/api/rer/native-approval-read', 'rer-native-approval-read+jwt', { manager: actor, approval: id, decision }),
      lastingYeses: async () => (await businessRead('/api/rer/standing-approvals-read', 'rer-standing-approvals-read+jwt', {})).standing,
      ...owner,
      async reopen(options) { await owner.reopen(options); await openFromBusiness() },
      // The Worker's time, also after advance().
      now,
      // Move everyone forward together and sign the person in again. Nothing waits.
      async advance(ms) {
        assert.ok(moved, 'This installation was not built with a movable clock')
        ahead += ms
        await moveClock()
        await (await owner.database('DB')).prepare('UPDATE oa_sessions SET expires_at=?').bind(now() + 3600000).run()
        // The Business renews the policy it last sent, so the Worker's own jobs still hold one.
        await protocol.adopt(protocol.document, { revision: protocol.revision })
      },
      stop: () => pairBusiness(2, { detached: true }),
      reader: { agent_id: protocol.agentId, client_id: 'rer-agent-conformance', consent: protocol.consent },
      async revocable(scope) {
        const { revocableAccess } = await import('../../operations/fixtures/agent-queues.mjs')
        const { grant, revoke } = await revocableAccess(protocol, scope)
        return { revoke, call: (name, args, requestState) => protocol.tool(name, args, { ...grant, requestState }) }
      },
      async delegate(scope, { separateAgent = false } = {}) {
        const identity = separateAgent ? { consent: randomUUID(),
          act: { sub: randomUUID(), name: 'Weekend editor', specialist: surface.specialist } } : {}
        const grant = { token: await accessToken(protocol, { scope, ...identity }) }
        return (name, args) => protocol.tool(name, args, grant)
      },
      async tools(scope) {
        const grant = scope ? { token: await accessToken(protocol, { scope }) } : {}
        return (await protocol.mcp('tools/list', {}, grant)).result.tools
      },
      async call(name, args, scope, requestState, consent = protocol.consent, client_id = 'rer-agent-conformance') {
        const answer = await protocol.tool(name, args, { requestState, token: await accessToken(protocol, { scope, consent, client_id }) })
        assert.ok(!/@|\/consent\/confirm|shop\.example\.test|\/l\/|Synthetic provider rejection/.test(JSON.stringify(answer.result)))
        return answer
      },
      decide: protocol.decideApproval,
      person: protocol.personJson,
      async control(path, body = {}, expected = 200) {
        const response = await protocol.personRequest(path, { method: 'POST', body: JSON.stringify(body) })
        assert.equal(response.status, expected, 'Control HTTP ' + response.status)
        return response.json()
      },
      async policy(rules, { silentOnSends = false, ...fields } = {}) {
        await protocol.adopt({ ...autonomousPolicy(), reviewers: ['sponsor'], rules: silentOnSends ? rules : answered(rules), ...fields })
      },
      // Business re-signs the unchanged policy every few minutes.
      renewPolicy: () => protocol.adopt(protocol.document, { revision: protocol.revision }),
      // A withdrawal advances the sequence without replacing the signed policy revision.
      revokeConsent: () => protocol.adopt(protocol.document, {
        revision: protocol.revision, revoked: { agents: [], consents: [protocol.consent] },
      }),
      async otherAgent(name, args, scope) {
        const token = await accessToken(protocol, { scope, act: { sub: randomUUID(), name: 'Other agent', specialist: surface.specialist } })
        return protocol.tool(name, args, { token })
      },
      async status(name, args, scope) {
        return (await protocol.tool(name, args, { token: await accessToken(protocol, { scope }) })).status
      },
      async tool(name, args, scope) {
        const answer = await protocol.tool(name, args, { token: await accessToken(protocol, { scope }) })
        if (answer.result?.isError || !answer.result?.structuredContent) throw new Error(name + ' refused')
        assert.ok(!/@|\/consent\/confirm|shop\.example\.test|\/l\//.test(JSON.stringify(answer.result)))
        return answer.result.structuredContent
      },
    }
  } catch (error) {
    await hosted.close()
    throw error
  }
}
