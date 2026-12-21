import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { productionModules } from '@runeditrun/rer/production-modules';
import { HOSTED_ORIGIN as origin } from '../../node_modules/@runeditrun/rer/cli/hosted-output.mjs';
import { bootstrapOwner, ownerBindings, ownerClaim, ownerKeys, ownerSession } from '../../node_modules/@runeditrun/rer/cli/hosted-owner.mjs';
import { verificationSponsors } from '../../node_modules/@runeditrun/rer/cli/agent-sponsors.mjs';
import { createProtocol } from '../../src/vendor/base/agent-door/conformance/protocol.mjs';
import { seconds, signJws } from '../../src/vendor/base/agent-door/conformance/crypto.mjs';
import { sqlStatements } from '../sql-statements.mjs';

const require = createRequire(import.meta.url);
const miniflare = createRequire(require.resolve('wrangler/package.json'))('miniflare');

// The conformance host deliberately excludes protocol tables from fixture writes.
// Use a disposable D1 of our own for the other people's synthetic queue history.
export async function queueInstallation(t) {
  const surface = JSON.parse(await readFile('agent-surface.json', 'utf8'));
  const claim = JSON.parse(await readFile('rer-setup.json', 'utf8')).steps.find(step => step.type === 'owner-claim');
  const [native] = await verificationSponsors(process.cwd(), surface.verification);
  const { email, sub } = native;
  const keys = await ownerKeys(process.cwd(), native, { email, sub });
  const { issuer, installationId, kid, pair, business } = keys;
  const bindings = { SESSION_SECRET: randomUUID(), CONTACT_HASH_SALT: randomUUID(), INSTALLATION_KEY: randomUUID() };
  let outbound = 0;
  async function buildOptions(dist) {
    const config = JSON.parse(await readFile(resolve(dist, 'server/wrangler.json'), 'utf8'));
    const rules = config.rules.map(({ type, globs }) => ({ type, include: globs }));
    return miniflare.convertV4MiniflareOptions({
      host: '127.0.0.1', port: 0, cf: false,
      workers: [{ name: 'ingress', modules: true, serviceBindings: { APP: 'app' },
        script: `export default { fetch(request, env) {
          const url = new URL(request.url);
          const target = new URL(url.pathname + url.search, '${origin}');
          const forwarded = new Request(target, request);
          forwarded.headers.set('Host', target.host);
          return env.APP.fetch(forwarded);
        } }`,
      }, { name: 'app',
        ...await productionModules(resolve(dist, 'server', config.main), rules, miniflare),
        compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
        d1Databases: ['DB'], r2Buckets: ['ASSETS_BUCKET'], queueProducers: { MANGO_JOBS: 'local-jobs' },
        bindings: {
          ...config.vars, ...ownerBindings(keys, { claim, native, email }), MANGO_PUBLIC_BASE_URL: origin,
          ...bindings,
          MAIL_PROVIDER: 'none',
        },
        outboundService() { outbound++; throw new Error('Unexpected outbound request'); },
      }],
    });
  }
  const options = await buildOptions('dist');
  const worker = new miniflare.Miniflare(options);
  t.after(async () => {
    await worker.dispose();
    assert.equal(outbound, 0);
  });
  const database = () => worker.getD1Database('DB', 'app');
  const db = await database();
  for (const file of (await readdir('migrations/core')).filter(name => name.endsWith('.sql')).sort()) {
    const statements = sqlStatements(await readFile('migrations/core/' + file, 'utf8'));
    if (statements.length) await db.batch(statements.map(sql => db.prepare(sql)));
  }
  const request = (url, init) => {
    assert.equal(new URL(url).origin, origin);
    return worker.dispatchFetch(url, { redirect: 'manual', ...init });
  };
  const hosted = { origin };
  const bootstrap = await bootstrapOwner({ hosted, request, native, claim, keys, email, sub,
    ...await ownerClaim({ hosted, keys, claim, email }) });
  const { cookie } = await ownerSession(bootstrap);
  assert.ok(cookie);
  async function applySettings(rev, detached = false) {
    const iat = seconds();
    const settings = await signJws(pair.privateKey, kid, 'rer-business-settings+jwt', {
      v: 1, iss: issuer, aud: origin, sub: installationId, business, email, owner_id: sub,
      jti: randomUUID(), iat, exp: iat + 300, rev, values: {}, logo: null, team: null, ...(detached ? { detached } : {}),
    });
    const response = await request(origin + '/api/rer/business-settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings }),
    });
    assert.equal((await response.json()).rev, rev);
  }
  await applySettings(1);
  const protocol = createProtocol({ fetch: request, origin, surface, signer: { issuer, installationId, kid, privateKey: pair.privateKey },
    person: { email, sub, cookie }, business, consent: randomUUID(), points: [], agentId: randomUUID(), seq: 0, revision: 0, listed: new Map() });
  const trust = { issuer, installationId, appOrigin: origin, publicKeys: { [kid]: await crypto.subtle.exportKey('jwk', pair.publicKey) } };
  return { protocol, database, trust,
    destinationHash: destination => createHash('sha256').update(bindings.CONTACT_HASH_SALT + ':' + destination).digest('hex'),
    switchBuild: async dist => worker.setOptions(await buildOptions(dist)), restart: () => worker.setOptions(options), stop: () => applySettings(2, true) };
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
