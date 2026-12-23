import { contract } from './contract';
import { healthLifetime } from './health-lifetime';
import { randomBytes } from 'node:crypto';

import { expect, test } from '@playwright/test';

import productionWorker from '../src/core/app/worker';
import { createAppServices } from '../src/core/app/app';
import { createProductionPlatform } from '../src/core/platform/runtime';
import { runtimeDeploymentHealth } from '../src/core/platform/deployment-identity';
import manifest from '../package.json' with { type: 'json' };
import type { AppBindings } from '../src/core/shared/platform';

function productionBindings(overrides: Partial<AppBindings> = {}): AppBindings {
  const windows = [{days: [0, 1, 2, 3, 4, 5, 6], startMinute: 9 * 60, endMinute: 20 * 60}];
  return {
    ASSETS: { fetch: () => Promise.resolve(new Response('asset fallback must not run')) },
    DB: {} as D1Database,
    ASSETS_BUCKET: {} as R2Bucket,
    MANGO_JOBS: {} as Queue<any>,
    SESSION_SIGNING_KEY: randomBytes(32).toString('hex'),
    INITIAL_OPERATOR_EMAILS: 'operator@example.test',
    CONTACT_HASH_SALT: randomBytes(32).toString('hex'),
    COMMERCE_STORE_URL: 'https://mango-entry.myshopify.com',
    COMMERCE_EXCLUSIVE_SHOP: 'mango-entry.myshopify.com',
    COMMERCE_API_TOKEN: 'commerce-token',
    COMMERCE_WEBHOOK_SECRET: 'commerce-secret',
    AI_PROVIDER_API_KEY: 'ai-key',
    AI_PROVIDER_MODEL: 'gpt-5.4-mini',
    MAIL_PROVIDER: 'resend', MAIL_PROVIDER_API_KEY: 'mail-key',
    MAIL_AUTH_FROM: 'Mango <offers@example.test>',
    MAIL_WEBHOOK_SECRET: 'synthetic-mail-webhook-secret',
    MAIL_WEBHOOK_ID: 'wh_123',
    SMS_PROVIDER_API_KEY: 'username:password',
    SMS_WEBHOOK_SECRET: 'sms-webhook-secret',
    SMS_CONFIRMATION_SENDER: '+61400000000',
    SMS_PROGRAMME_POLICY: JSON.stringify({
      brand: 'Mango', programme: 'Newsletter', category: 'newsletter', frequency: 'Weekly',
      jurisdiction: 'AU', support: 'help@example.test', providerAlreadyReplies: false,
      policySource: 'https://policy.example.test/production-entry-fixture',
      policyVerifiedAt: new Date(Date.now() - 1000).toISOString(),
      policyExpiresAt: new Date(Date.now() + 86400000).toISOString(),
      providerWindows: windows, jurisdictionWindows: windows, recipientWindows: windows,
    }),
    MANGO_PUBLIC_BASE_URL: 'https://operator.example.test',
    MANGO_APP_VERSION: 'test',
    MANGO_ALLOWED_LINK_HOSTS: 'shop.example.test',
    MANGO_TEST_EMAIL_ALLOWLIST: 'operator@example.test',
    MANGO_TEST_SMS_ALLOWLIST: '+61400000000',
    MANGO_RECONCILIATION_INTERVAL_MINUTES: '15',
    MANGO_UNRESOLVED_OUTCOME_HOURS: '48',
    MANGO_EMAIL_HANDOFFS_PER_MINUTE: '10',
    MANGO_SMS_HANDOFFS_PER_MINUTE: '5',
    MANGO_DELIVERABILITY_WINDOW_DAYS: '30',
    MAIL_SENDER_NAME: 'Mango',
    MAIL_REPLY_TO: 'help@example.test',
    MAIL_PHYSICAL_ADDRESS: '1 Example Street, Brisbane QLD 4000',
    ...overrides,
  };
}





// The production entry never routes outbox requests, including spoofed loopback hosts.
const host = 'localhost';



export const walk0 = async () => {
  const response = await productionWorker.fetch(
    new Request('https://operator.example.test/api/_local/bootstrap', {
      method: 'POST',
      headers: {
        Host: 'localhost',
        'X-Mango-Local-Bootstrap-Token': randomBytes(32).toString('hex'),
      },
    }),
    productionBindings(),
    {} as ExecutionContext,
  );

  expect(response.status).toBe(404);
  await expect(response.json()).resolves.toEqual({ error: 'not_found' });
};
export const walk2 = async () => {
  const response = await productionWorker.fetch(new Request('https://operator.example.test/__dev/outbox', {headers:{Host:host}}), productionBindings({ MANGO_APP_VERSION: 'local' }), {} as ExecutionContext);
  expect(response.status).toBe(404);
  expect(await response.text()).not.toContain('Development outbox');
};

export async function checkMailOffProof() {
  const direct = { RER_DEPLOY_FINGERPRINT: '1'.repeat(64), RER_DEPLOY_VERSION: '1.2.3', RER_VERSION: { id: crypto.randomUUID() } };
  const managed = { RER_RELEASE_DIGEST: '2'.repeat(64), RER_VERSION_METADATA: { id: crypto.randomUUID() } };
  const source = 'f'.repeat(40);
  for (const identity of [direct, managed]) {
    const env = productionBindings({ ...identity, RER_DEPLOY_SOURCE: source, MAIL_PROVIDER: 'none', MAIL_PROVIDER_API_KEY: undefined });
    const { authService } = createAppServices(createProductionPlatform(env));
    const request = new Request('https://operator.example.test/auth/rer-mail-proof', {
      method: 'HEAD', headers: { 'rer-mail-proof': 'rer-mail-proof/1' },
    });
    const response = await authService.handle(request, env);
    expect(response?.status).toBe(200);
    expect(response?.headers.get('rer-mail-proof')).toBe('rer-mail-proof/1');
    expect(response?.headers.get('rer-mail-proof-availability')).toBe('none');
  }
  expect(runtimeDeploymentHealth(productionBindings({ ...direct, RER_DEPLOY_SOURCE: source }))).toEqual({
    ok: true, version: direct.RER_DEPLOY_VERSION,
    deployment: { sourceSha: source, fingerprint: direct.RER_DEPLOY_FINGERPRINT, versionId: direct.RER_VERSION.id },
  });
  expect(runtimeDeploymentHealth(productionBindings({ ...managed, RER_DEPLOY_SOURCE: source }))).toEqual({
    ok: true, version: manifest.version,
    deployment: { sourceSha: source, fingerprint: managed.RER_RELEASE_DIGEST, versionId: managed.RER_VERSION_METADATA.id },
  });
  expect(runtimeDeploymentHealth(productionBindings(managed)).deployment).toEqual({
    sourceSha: null, fingerprint: managed.RER_RELEASE_DIGEST, versionId: managed.RER_VERSION_METADATA.id,
    missing: ['RER_DEPLOY_SOURCE'],
  });
}

export const walk3 = async () => {
   // Several sequential real deadlines live inside this one contract case.
  const delay = (ms:number) => new Promise(resolve => setTimeout(resolve,ms));
  const rejected = () => Promise.reject(new Error('private provider error must not escape'));
  const healthy = (queue:Partial<Queue<any>>, database:()=>Promise<unknown> = async()=>({success:true}), storage:()=>Promise<unknown> = async()=>null) =>
    productionBindings({DB:{prepare:()=>({bind(){return this;},run:database})} as unknown as D1Database,
      ASSETS_BUCKET:{head:storage} as unknown as R2Bucket,MANGO_JOBS:queue as Queue<any>});
  const read = (env:AppBindings) => productionWorker.fetch(new Request('https://operator.example.test/health'),env,{waitUntil: () => {}} as unknown as ExecutionContext);
  await healthLifetime(healthy, read);
  // The last scheduled run stands beside the answer. A database that returns no rows for it leaves it unknown.
  const send=async()=>{},tick=Date.now()-3*86400_000;
  const stopped=await read(healthy({send},async()=>({success:true,results:[{scheduled_at:tick,entered_at:tick,finished_at:tick,outcome:'failed'}]})));
  expect(stopped.status).toBe(200);
  expect((await stopped.json() as any).schedule).toEqual({state:'overdue',lastTickAt:new Date(tick).toISOString(),outcome:'failed'});
  expect(await (await read(healthy({send},async()=>({success:true,results:[]})))).json()).toMatchObject({schedule:{state:'not-observed',lastTickAt:null,outcome:null}});
  expect(await (await read(healthy({send}))).json()).not.toHaveProperty('schedule');
  // A setting lost in a deployment is named, without any value.
  const incomplete=await read({...healthy({send}),CONTACT_HASH_SALT:undefined} as unknown as AppBindings);
  expect(incomplete.status).toBe(503);
  expect(await incomplete.json()).toEqual({ok:false,status:'misconfigured',settings:['CONTACT_HASH_SALT']});
  for (const ms of [850,1100,1400]) {
    let sends=0;
    const env=healthy({send:async()=>{sends++;await delay(ms);}});
    for(let i=0;i<(ms===1100?12:1);i++) {
      const response=await read(env);
      expect(response.status).toBe(200);
      const body=await response.json() as any;
      expect(body).toMatchObject({ok:true,status:'ok',queue:{slow:true,cached:i>0}});
      expect(body.queue.ms).toBeGreaterThanOrEqual(ms-50);
      expect(body).not.toHaveProperty('failures');
    }
    expect(sends).toBe(1);
  }
  let sends=0;
  const shared=healthy({send:async()=>{sends++;await delay(1100);}});
  const concurrent=await Promise.all(Array.from({length:12},()=>read(shared)));
  expect(concurrent.map(response=>response.status)).toEqual(Array(12).fill(200));
  expect(sends).toBe(1);
  for(const [dependency,env] of [
    ['queue',healthy({send:rejected})],
    ['database',healthy({send:async()=>{}},rejected)],
    ['storage',healthy({send:async()=>{}},undefined,rejected)],
    ['queue',healthy({send:()=>new Promise(()=>{})})],
    ['database',healthy({send:async()=>{}},()=>new Promise(()=>{}))],
    ['storage',healthy({send:async()=>{}},undefined,()=>new Promise(()=>{}))],
  ] as const) {
    const started=Date.now(),response=await read(env);
    expect(response.status).toBe(503);
    const body=await response.json() as any;
    expect(body).toMatchObject({ok:false,status:'unavailable',failures:[{dependency,code:expect.stringMatching(/^(unreachable|timeout)$/)}]});
    expect(JSON.stringify(body)).not.toContain('private provider');
    expect(Date.now()-started).toBeLessThan(2000);
  }
};
