import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { productionModules } from '@runeditrun/rer/production-modules';
import { HOSTED_ORIGIN as origin } from '../../node_modules/@runeditrun/rer/cli/hosted-output.mjs';
import { bootstrapOwner, ownerBindings, ownerClaim, ownerKeys, ownerSession } from '../../node_modules/@runeditrun/rer/cli/hosted-owner.mjs';
import { businessOpenSession } from '../../node_modules/@runeditrun/rer/cli/hosted-business-open.mjs';
import { verificationSponsors } from '../../node_modules/@runeditrun/rer/cli/agent-sponsors.mjs';
import { createProtocol } from '../../src/vendor/base/agent-door/conformance/protocol.mjs';
import { accessToken, seconds, signJws } from '../../src/vendor/base/agent-door/conformance/crypto.mjs';
import { sqlStatements } from '../sql-statements.mjs';
import { movedClockModules } from './moved-clock.mjs';

const require = createRequire(import.meta.url);
const miniflare = createRequire(require.resolve('wrangler/package.json'))('miniflare');

// The conformance host deliberately excludes protocol tables from fixture writes.
// Use a disposable D1 of our own for the other people's synthetic queue history.
export async function queueInstallation(t, { through = '9999', localPolicy = false, signupChallenge } = {}) {
  const surface = JSON.parse(await readFile('agent-surface.json', 'utf8'));
  const claim = JSON.parse(await readFile('rer-setup.json', 'utf8')).steps.find(step => step.type === 'owner-claim');
  const [native] = await verificationSponsors(process.cwd(), surface.verification);
  const { email, sub } = native;
  const keys = await ownerKeys(process.cwd(), native, { email, sub });
  const { issuer, installationId, kid, pair, business } = keys;
  const config = JSON.parse(await readFile('dist/server/wrangler.json', 'utf8'));
  const rules = config.rules.map(({ type, globs }) => ({ type, include: globs }));
  let outbound = 0, ahead = 0;
  const now = () => Date.now() + ahead;
  const salt = randomUUID();
  const built = await productionModules(resolve('dist/server', config.main), rules, miniflare);
  const fixture = {
    host: '127.0.0.1', port: 0, cf: false,
    workers: [{ name: 'ingress', modules: true, serviceBindings: { APP: 'app' },
      script: `export default { fetch(request, env) {
        const url = new URL(request.url);
        if (env.ONLY_READ && (request.method !== 'GET' || url.pathname !== env.ONLY_READ || url.search))
          return new Response('Isolated', { status: 503 });
        const target = new URL(url.pathname + url.search, '${origin}');
        const forwarded = new Request(target, request);
        forwarded.headers.set('Host', target.host);
        // Node's fetch writes its own Sec-Fetch-Mode over the one a browser sends with a form.
        if (request.headers.get('Sec-Fetch-Dest') === 'document') forwarded.headers.set('Sec-Fetch-Mode', 'navigate');
        if (env.LOCAL_EDITOR && request.headers.get('Origin') === url.origin) forwarded.headers.set('Origin', target.origin);
        return env.APP.fetch(forwarded);
      } }`,
    }, { name: 'app',
      ...built,
      compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
      d1Databases: ['DB'], r2Buckets: ['ASSETS_BUCKET'], queueProducers: { MANGO_JOBS: 'local-jobs' },
      bindings: {
        ...config.vars, ...ownerBindings(keys, { claim, native, email }), MANGO_PUBLIC_BASE_URL: origin,
        SESSION_SECRET: randomUUID(), CONTACT_HASH_SALT: salt, INSTALLATION_KEY: randomUUID(),
        MAIL_PROVIDER: 'none',
      },
      outboundService(request) {
        if (signupChallenge && request.url === 'https://challenges.cloudflare.com/turnstile/v0/siteverify')
          return signupChallenge.fetch(request);
        outbound++;
        throw new Error('Unexpected outbound request');
      },
    }],
  };
  let options = miniflare.convertV4MiniflareOptions(fixture);
  const worker = new miniflare.Miniflare(options);
  t.after(async () => {
    await worker.dispose();
    assert.equal(outbound, 0);
  });
  const database = () => worker.getD1Database('DB', 'app');
  const migrations = (await readdir('migrations/core')).filter(name => name.endsWith('.sql')).sort();
  async function migrate(limit = '9999') {
    const db = await database();
    while (migrations.length && migrations[0].slice(0, 4) <= limit) {
      const statements = sqlStatements(await readFile('migrations/core/' + migrations[0], 'utf8'));
      if (statements.length) await db.batch(statements.map(sql => db.prepare(sql)));
      migrations.shift();
    }
  }
  await migrate(through);
  const request = (url, init) => {
    assert.equal(new URL(url).origin, origin);
    return worker.dispatchFetch(url, { redirect: 'manual', ...init });
  };
  const hosted = { origin };
  const bootstrap = await bootstrapOwner({ hosted, request, native, claim, keys, email, sub,
    ...await ownerClaim({ hosted, keys, claim, email }) });
  const { cookie } = await ownerSession(bootstrap);
  assert.ok(cookie);
  async function applySettings(rev, detached = false, subject = installationId) {
    const iat = seconds(now);
    const settings = await signJws(pair.privateKey, kid, 'rer-business-settings+jwt', {
      v: 1, iss: issuer, aud: origin, sub: subject, business, email, owner_id: sub,
      jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team: null, ...(detached ? { detached } : {}),
    });
    const response = await request(origin + '/api/rer/business-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings }),
    });
    assert.equal((await response.json()).rev, rev);
  }
  if (localPolicy) {
    // Retain the authenticated native owner, with no paired Business bindings.
    fixture.workers[0].bindings = { LOCAL_EDITOR: true };
    const app = fixture.workers[1];
    app.bindings = Object.fromEntries(Object.entries(app.bindings).filter(([name]) =>
      !name.startsWith('RER_OWNER_CLAIM_') && name !== 'RER_BUSINESS_TRUST'));
    options = miniflare.convertV4MiniflareOptions(fixture);
    await worker.setOptions(options);
  } else await applySettings(1);
  // Model retained D1 under a different installation configuration. Both
  // settings deliveries go through the signed receiver at increasing revisions.
  async function mismatchedSettings(rev) {
    const subject = randomUUID();
    const workers = fixture.workers.map(w => w.name !== 'app' ? w : {
      ...w, bindings: { ...w.bindings, RER_OWNER_CLAIM_INSTALLATION_ID: subject },
    });
    await worker.setOptions(miniflare.convertV4MiniflareOptions({ ...fixture, workers }));
    try { await applySettings(rev, false, subject); }
    finally { await worker.setOptions(options); }
  }
  const protocol = createProtocol({ fetch: request, origin, surface, signer: { issuer, installationId, kid, privateKey: pair.privateKey },
    person: { email, sub, cookie }, business, consent: randomUUID(), points: [], agentId: randomUUID(), seq: 0, revision: 0, listed: new Map() });
  // The claim shows only who holds the deployment. The owner decides after opening Mango from the Business.
  // A build or a store from before signed Opens asks for none.
  let opened = false;
  async function openFromBusiness() {
    if (opened || localPolicy) return;
    const offered = await request(origin + '/auth/business-open', { method: 'HEAD' });
    if (offered.headers.get('rer-business-open-signed') !== '1') return;
    protocol.person.cookie = await businessOpenSession({ origin, preparation: async () => ({ database }),
      navigate: (path, { headers, body }) => request(origin + '/' + path, { method: 'POST', body,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers, 'Sec-Fetch-Dest': 'document' } }),
    }, { signer: protocol.signer, ownerId: sub });
    opened = true;
  }
  await openFromBusiness();
  async function restart() {
    await worker.setOptions(options);
    await openFromBusiness();
  }
  const trust = { issuer, installationId, appOrigin: origin, publicKeys: { [kid]: await crypto.subtle.exportKey('jwk', pair.publicKey) } };
  // Move the Business, the agent and the Worker forward together. The Business keeps
  // renewing the policy it last sent, and the person signs in again.
  async function advance(ms) {
    ahead += ms;
    protocol.now = now;
    const app = fixture.workers[1];
    if (app.modules === built.modules) app.modules = movedClockModules(built, config.main);
    app.bindings.TEST_CLOCK_MS = String(ahead);
    options = miniflare.convertV4MiniflareOptions(fixture);
    await worker.setOptions(options);
    await (await database()).prepare('UPDATE oa_sessions SET expires_at=?').bind(now() + 3600000).run();
  }
  // The return drills replace only the built Worker on this same installation.
  async function returnTo(build, { onlyRead } = {}) {
    const server = resolve(build, 'server');
    const previous = JSON.parse(await readFile(resolve(server, 'wrangler.json'), 'utf8'));
    const modules = await productionModules(resolve(server, previous.main),
      previous.rules.map(({ type, globs }) => ({ type, include: globs })), miniflare);
    // Model an external maintenance boundary. No door request reaches the
    // returned Worker when only the named native evidence read is allowed.
    const workers = fixture.workers.map(w => {
      if (w.name === 'app') return { ...w, ...modules };
      if (!onlyRead) return w;
      return { ...w, bindings: { ONLY_READ: onlyRead } };
    });
    await worker.setOptions(miniflare.convertV4MiniflareOptions({ ...fixture, workers }));
  }
  const destinationHash = destination => createHash('sha256')
    .update(salt + ':' + destination).digest('hex');
  return { protocol, localOrigin: (await worker.ready).origin, database, applySettings, mismatchedSettings, trust, returnTo,
    async migrate(limit) { await migrate(limit); await openFromBusiness(); },
    claimed: cookie, destinationHash, advance, restart, stop: () => applySettings(2, true) };
}

// Change both the sponsor and the named reviewer. A sponsor can read an
// approval even without permission to decide it.
export async function otherPeople(db, queue, source) {
  const refs = queue === 'approvals' ? 'approvers' : 'reviewers';
  const result = await db.prepare(`WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM seq WHERE n<400)
    INSERT INTO agent_door_${queue}(id,state,saved)
    SELECT 'hidden-'||n,state,json_set(saved,'$.principal.person.id','other-'||n,
      '$.${refs}',json_array('person:other-'||n),'$.summary.items',json_array('hidden-summary'))
    FROM agent_door_${queue},seq WHERE id=?`).bind(source).run();
  assert.equal(result.meta.changes, 400);
}

// Retire the exact short-lived synthetic grant through the public receiver.
export async function revocableAccess(c, scope) {
  const jti = randomUUID(), iat = seconds(c.now), exp = iat + 240;
  const grant = { token: await accessToken(c, { jti, iat, exp, ...(scope ? { scope } : {}) }) };
  async function revoke() {
    // Sent now, which may be long after the grant expired.
    const sent = seconds(c.now);
    const revocation = await signJws(c.signer.privateKey, c.signer.kid, 'rer-agent-access-revocation+jwt', {
      iss: c.signer.issuer, aud: c.origin, installation_id: c.signer.installationId, business: c.business,
      token_id: jti, token_exp: exp, iat: sent, exp: sent + 300,
    });
    const response = await c.request('/api/rer/agent-access/revoke', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revocation }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).revoked, true);
  }
  return { grant, revoke };
}
