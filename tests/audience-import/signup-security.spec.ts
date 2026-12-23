import {eraseFixture} from './erase';
import { test, expect } from '@playwright/test';
import { native } from './native';
import { requests } from '../audience-controls/runtime';
import { createApp } from '../../src/core/app/app';
import { createSignupRoutes, signupDescription, loadSignupDescription } from '../../src/core/features/audience/signup-routes';
import { recordSignupFormView } from '../../src/core/features/audience/signup-form-analytics';
import { networkBlockKey, signupNetwork } from '../../src/core/features/audience/signup-security';
import { createAudiencePublicRoutes } from '../../src/core/features/audience/public-routes';

// Each case boots a native Worker and exercises the complete admission path.
test.describe.configure({ timeout: 120000 });

function client(f: Awaited<ReturnType<typeof native>>['f']) {
 const app = createSignupRoutes(f.services.audienceService, f.platform, f.db);
 return (email: string, ip = '192.0.2.44', extra: object = {}) => app.request('https://mango.example.test/subscribe', {method:'POST', headers:{'Content-Type':'application/json','CF-Connecting-IP':ip}, body:JSON.stringify({email,consent:true,disclosure:signupDescription(f.platform).disclosure,...extra})});
}
async function snapshot(db:D1Database) {
 return Promise.all(['contacts','consent_evidence','consent_confirmations','consent_capture_metadata','contact_history','audience_signup_requests','oa_limits'].map(table=>db.prepare(`SELECT * FROM ${table} ${table==='oa_limits'?"WHERE key NOT LIKE 'signup-challenge:%' AND key NOT LIKE 'signup-refused:%'":''} ORDER BY 1`).all().then(result=>result.results)));
}
function confirmationUrl(f:Awaited<ReturnType<typeof native>>['f']) { return f.outbound.at(-1)!.text.match(/https:\/\/\S+/)[0]; }

test('security: confirmation scanner GET and HEAD write nothing; affirmative POST alone consumes token',async()=>{
 const h=await native();try {
  await client(h.f)('scanner@example.test'); const url=confirmationUrl(h.f);const app=createAudiencePublicRoutes(h.f.services.audienceService); const before=await snapshot(h.f.db);
  const get=await app.request(url);expect(get.status).toBe(200);expect(await get.text()).toContain('method="post"');
  expect((await app.request(url,{method:'HEAD'})).status).toBe(200);expect(await snapshot(h.f.db)).toEqual(before);
  expect((await app.request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status).toBe(400);expect(await snapshot(h.f.db)).toEqual(before);
  const posted=await app.request(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'});expect(posted.status).toBe(200);
  expect(await h.f.db.prepare('SELECT email_status FROM contacts').first()).toEqual({email_status:'subscribed'});
  expect((await app.request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"confirm":true}'})).status).toBe(410);
 }finally{await h.close();}
});
test.describe('security: public capture preserves subscribed, suppressed, erased suppression, complaint and owner blocks and a pre-fix erasure without mail or evidence; an erased unsubscriber returns only through their own confirmation',()=>{
 // Each state uses a fresh migrated installation and has its own test deadline.
 for(const state of ['subscribed','suppressed','erased-suppressed','erased-complaint','erased-owner-block','pre-fix-erasure','erased-optout'])test(`public capture after ${state}`,async()=>{
 const h=await native();try{
  const audience=h.f.services.audienceService,call=client(h.f);await call('existing@example.test');const token=confirmationUrl(h.f).split('/').at(-1)!;await audience.confirmConsent(token);
  const contact=await h.f.db.prepare('SELECT id FROM contacts').first<{id:string}>();
  if(state==='erased-optout'){const action=await audience.issueUnsubscribeToken(contact!.id,'email');await audience.unsubscribeWithToken(action.token);}
  if(state.endsWith('suppressed'))await audience.recordBounce({providerEventId:'hard-bounce',destination:'existing@example.test',kind:'hard',occurredAt:new Date()});
  if(['erased-complaint','pre-fix-erasure'].includes(state))await audience.recordBounce({providerEventId:'complaint',destination:'existing@example.test',kind:'complaint',occurredAt:new Date()});
  // The owner's integration calls its block an unsubscribe; only its owner marker keeps the recipient from clearing it.
  if(state==='erased-owner-block')await audience.recordProviderSuppression({destination:'existing@example.test',channel:'email',cause:'recipient-unsubscribe',occurredAt:new Date(),providerEventId:'integration:synthetic-owner:block'});
  if(state==='erased-optout'){
    await call('synthetic-mango-bot@example.test','192.0.2.44',{website:'robot'});
    expect((await h.f.db.prepare("SELECT count(*) AS n FROM oa_limits WHERE key LIKE 'signup-refused:%'").first())!.n).toBeGreaterThan(0);
  }
  if(state.startsWith('erased')||state==='pre-fix-erasure')await eraseFixture(h.f,contact!.id);
  if(state==='erased-optout')expect((await h.f.db.prepare("SELECT count(*) AS n FROM oa_limits WHERE key LIKE 'signup-refused:%'").first())!.n).toBe(0);
  if(state==='pre-fix-erasure'){
    // Prior data: an erasure before this fix replaced the complaint with one erasure opt-out under a plain id.
    const erased=await h.f.db.prepare("SELECT created_at FROM surviving_opt_outs WHERE reason='erasure-opt-out'").first<{created_at:number}>();
    await h.f.db.batch([h.f.db.prepare('DELETE FROM contact_suppressions'),h.f.db.prepare("DELETE FROM surviving_opt_outs WHERE reason<>'erasure-opt-out'"),h.f.db.prepare('UPDATE surviving_opt_outs SET id=?').bind(crypto.randomUUID())]);
    // A provider unsubscribe that arrives later, stamped before that erasure, leaves that lone opt-out refused.
    await audience.recordChannelOptOut({destination:'existing@example.test',channel:'email',reason:'provider-unsubscribe',occurredAt:new Date(erased!.created_at-60000)});
  }
  const before=await snapshot(h.f.db);const sent=h.f.outbound.length;
  expect((await call('existing@example.test','192.0.2.45')).status).toBe(202);
  const after=await snapshot(h.f.db);
  if(state==='erased-optout'){
    // The erased unsubscriber's own request recreates an unsubscribed profile holding only that
    // request's evidence, and one confirmation; only their affirmative POST subscribes it (CONT-013, CONT-027).
    expect(h.f.outbound).toHaveLength(sent+1);
    expect(after[0]).toEqual([expect.objectContaining({email_status:'unsubscribed'})]);
    expect(after[1]).toEqual([expect.objectContaining({capture_method:'hosted-signup-form',confirmed_at:null})]);
    expect(after[4].map((row:any)=>row.kind).sort()).toEqual(['confirmation-attempted','confirmation-handed-off','consent-captured','resubscribe-request']);
    const link=confirmationUrl(h.f),app=createAudiencePublicRoutes(h.f.services.audienceService);
    expect((await app.request(link)).status).toBe(200);expect(await snapshot(h.f.db)).toEqual(after);
    expect((await app.request(link,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"confirm":true}'})).status).toBe(200);
    expect(await h.f.db.prepare('SELECT email_status FROM contacts').first()).toEqual({email_status:'subscribed'});
    return;
  }
  expect(h.f.outbound).toHaveLength(sent);
  // An erased suppression, complaint or owner block stays suppressed; a pre-fix erasure stays unsubscribed.
  if(state.startsWith('erased')||state==='pre-fix-erasure'){expect(after[0]).toEqual([expect.objectContaining({email_status:state==='pre-fix-erasure'?'unsubscribed':'suppressed'})]);expect(after.slice(1,4)).toEqual(before.slice(1,4));expect(after[5]).toEqual(before[5]);expect(after[4]).toEqual([expect.objectContaining({kind:'resubscribe-refused'})]);}
  else {expect(after.slice(0,4)).toEqual(before.slice(0,4));expect(after[5]).toEqual(before[5]);
    if(state==='suppressed'){expect(after[4]).toHaveLength(before[4].length+1);expect(after[4]).toContainEqual(expect.objectContaining({kind:'resubscribe-refused'}));}
    else expect(after[4]).toEqual(before[4]);}
 }finally{await h.close();}
 });
});
test('security: equivalent IP addresses share a signup budget and invalid IPs fail closed', async () => {
 const h = await native();
 try {
  const { f } = h;
  const operator = await requests(f);
  const { levels }: { levels: { networkUnchallenged: number } } = await operator.json('/api/audience/signup-allowance');
  const app = createApp(f.bindings, f.platform);
  const url = new URL('/subscribe', f.platform.config.publicBaseUrl);
  const info = await app.request(new URL('/subscribe/info', url).href, undefined, f.bindings);
  expect(info.status).toBe(200);
  const { disclosure } = await info.json() as { disclosure: string };
  const signup = (email: string, ip?: string) => app.request(url.href, {
   method: 'POST',
   headers: { 'Content-Type': 'application/json', ...(ip === undefined ? {} : { 'CF-Connecting-IP': ip }) },
   body: JSON.stringify({ email, consent: true, disclosure }),
  }, f.bindings);

  const networks = [
   { name: 'IPv6 prefix', first: '2001:db8:1:2::1', last: '2001:db8:1:2::2', equivalent: ['2001:0db8:0001:0002:ffff:0:0:1'], other: '2001:db8:1:3::1' },
   { name: 'IPv4 and mapped IPv6', first: '192.0.2.44', last: '192.0.2.44', equivalent: ['::ffff:c000:22c', '::ffff:192.0.2.44'], other: '192.0.2.45' },
  ];
  const expectSignup = async (email: string, ip: string) => {
   expect((await signup(email, ip)).status).toBe(202);
   expect(f.outbound.at(-1)?.to).toEqual([email]);
  };

  for (const [networkIndex, network] of networks.entries()) {
   await test.step(network.name, async () => {
    await expectSignup(`first-${networkIndex}@example.test`, network.first);
    // Model earlier admissions in the real D1 counter, leaving one slot to spend through the form.
    const seeded = await f.db.prepare("UPDATE oa_limits SET count=? WHERE key LIKE 'signup:%' AND count=1")
     .bind(levels.networkUnchallenged - 1).run();
    expect(seeded.meta.changes).toBe(1);
    await expectSignup(`last-${networkIndex}@example.test`, network.last);

    const handoffs = f.outbound.length;
    for (const [index, ip] of network.equivalent.entries()) {
     const refused = await signup(`blocked-${networkIndex}-${index}@example.test`, ip);
     expect(refused.status).toBe(429);
     expect(Number(refused.headers.get('Retry-After'))).toBeGreaterThan(0);
    }
    expect(f.outbound).toHaveLength(handoffs);
   });
  }
  const handoffs = f.outbound.length;
  for (const ip of [undefined, 'invalid', '999.1.2.3', '2001:db8::1%eth0', '192.0.2.1, 192.0.2.2']) {
   const refused = await signup('invalid@example.test', ip);
   expect(refused.status).toBe(400);
   expect(await refused.json()).toMatchObject({ error: 'client_ip_required' });
  }
  expect(f.outbound).toHaveLength(handoffs);
  for (const [index, network] of networks.entries()) {
   await expectSignup(`other-${index}@example.test`, network.other);
  }
  await test.step('many IPv6 networks of one customer leave room for everyone else', async () => {
   // The shared pool is counted by the minute, so stay inside one.
   const second = new Date().getSeconds();
   if (second > 35) await new Promise(resolve => setTimeout(resolve, (61 - second) * 1000));
   const customer = async (index: number) => (await signup(`customer-${index}@example.test`, `2001:db8:9:${index}::1`)).status;
   expect(await customer(0)).toBe(202);
   // Model the sign-ups between the first and the last this customer may add in a minute.
   const block = await networkBlockKey(f.platform.config.contactHashSalt, signupNetwork('2001:db8:9::1')!);
   expect((await f.db.prepare('UPDATE oa_limits SET count=32 WHERE key=? AND count=1').bind('signup-block-minute:' + block).run()).meta.changes).toBe(1);
   expect([await customer(1), await customer(2)]).toEqual([202, 429]);
   await expectSignup('beside@example.test', '2001:db8:a:1::1');
   await expectSignup('beside-v4@example.test', '192.0.2.46');
  });
 } finally {
  await h.close();
 }
});
test('security: durable global allowance advances monotonically, reserves its last slot atomically and survives restart',async()=>{
 const h=await native();try{
  await test.step('durable allowance never resets from a late older request',async()=>{
 const {takeSignupAllowance}=await import('../../src/core/features/audience/signup-security');
  expect(await takeSignupAllowance(h.f.db,'window-race',10,1)).toBe(true);expect(await takeSignupAllowance(h.f.db,'window-race',10,1)).toBe(false);
  expect(await takeSignupAllowance(h.f.db,'window-race',11,1)).toBe(true);expect(await takeSignupAllowance(h.f.db,'window-race',10,1)).toBe(false);expect(await takeSignupAllowance(h.f.db,'window-race',11,1)).toBe(false);
  expect(await h.f.db.prepare("SELECT window,count FROM oa_limits WHERE key='window-race'").first()).toEqual({window:11,count:1});

  });
  await h.f.db.prepare('INSERT INTO oa_limits(key,window,count) VALUES(?,?,?)').bind('signup-global',Math.floor(Date.now()/3600000),999).run();
  const results=await Promise.all(Array.from({length:6},(_,i)=>client(h.f)(`global-${i}@example.test`,`192.0.2.${60+i}`)));
  expect(results.filter(r=>r.status===202)).toHaveLength(1);for(const response of results.filter(r=>r.status===429)){expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(0);expect(await response.json()).toMatchObject({error:'rate_limited'});}expect(h.f.outbound).toHaveLength(1);expect(await h.f.db.prepare("SELECT count FROM oa_limits WHERE key='signup-global'").first()).toEqual({count:1000});
  const restarted=await h.restart();expect((await client(restarted)('restart@example.test','198.51.100.1')).status).toBe(429);expect(restarted.outbound).toHaveLength(0);
  for(const [email,kind] of [['hard@example.test','hard'],['complaint@example.test','complaint']] as const){await restarted.services.audienceService.recordBounce({destination:email,kind,occurredAt:new Date(),providerEventId:`test-exhausted-${kind}`});const response=await client(restarted)(email,'198.51.100.2');expect(response.status).toBe(429);expect(await response.json()).toMatchObject({error:'rate_limited'});}expect(restarted.outbound).toHaveLength(0);
 }finally{await h.close();}
});
test('security: sender and Turnstile preflight fail closed before contact storage; valid challenge is single use',async()=>{
 const h=await native();try{
  const originalIdentity={...h.f.platform.config.mailSender};
  await test.step('sender preflight refuses each missing field without storage',async()=>{const identity={...h.f.platform.config.mailSender};for(const field of ['displayName','fromEmail','replyToEmail','physicalAddress'] as const){Object.assign(h.f.platform.config.mailSender,identity,{[field]:''});const before=await snapshot(h.f.db);expect((await client(h.f)('no-identity@example.test')).status).toBe(503);expect(await snapshot(h.f.db)).toEqual(before);}expect(h.f.outbound).toHaveLength(0);});
  Object.assign(h.f.platform.config.mailSender,originalIdentity);
  Object.assign(h.f.platform.config,{signupTurnstile:{siteKey:'test-site',secretKey:'test-secret'}});const call=client(h.f);const before=await snapshot(h.f.db);
  expect((await call('missing@example.test')).status).toBe(400);expect(await snapshot(h.f.db)).toEqual(before);
  const original=globalThis.fetch;
  try{for(const reply of [{success:false},{success:true,action:'other',hostname:'mango.example.test'},{success:true,action:'newsletter-signup',hostname:'evil.example.test'},null]){
   globalThis.fetch=async (input,init)=>new URL(input instanceof Request ? input.url : String(input)).hostname === 'challenges.cloudflare.com' ? reply===null ? Promise.reject(new Error('unavailable')) : Response.json(reply) : original(input,init);
   expect((await call('bad@example.test','192.0.2.45',{'cf-turnstile-response':crypto.randomUUID()})).status).toBe(400);expect(await snapshot(h.f.db)).toEqual(before);
  }
  globalThis.fetch=async(input,init)=>{if(new URL(input instanceof Request ? input.url : String(input)).hostname !== 'challenges.cloudflare.com')return original(input,init);const form=new URLSearchParams(await new Request(input,init).text());expect(form.get('secret')).toBe('test-secret');expect(['good-token','expired-token','popup-token']).toContain(form.get('response'));return Response.json({success:true,challenge_ts:new Date(Date.now()-(form.get('response')==='expired-token'?301000:0)).toISOString(),action:'newsletter-signup',hostname:'mango.example.test'});};
  expect((await call('valid@example.test','192.0.2.46',{'cf-turnstile-response':'good-token'})).status).toBe(202);expect(h.f.outbound).toHaveLength(1);
  expect((await call('expired@example.test','192.0.2.46',{'cf-turnstile-response':'expired-token'})).status).toBe(400);
  expect((await call('reused@example.test','192.0.2.46',{'cf-turnstile-response':'good-token'})).status).toBe(400);expect(h.f.outbound).toHaveLength(1);
  await test.step('a new popup requires a fresh challenge even with hosted verification disabled', async () => {
    const storefront = 'https://storefront.example.test';
    await h.f.db.prepare(`INSERT INTO signup_settings(id,frequency_disclosure,updated_by,updated_at,embed_origins,challenge_enabled,popup_dismiss_days)
      VALUES('newsletter','Monthly','fixture-owner',1,?,0,7)`).bind(JSON.stringify([storefront])).run();
    const app = createSignupRoutes(h.f.services.audienceService, h.f.platform, h.f.db);
    const info = await loadSignupDescription(h.f.platform, {popup: true});
    expect(info.turnstileSiteKey).toBe(h.f.platform.config.signupTurnstile?.siteKey);
    const submitPopup = (email: string, token?: string) => app.request('/subscribe?' + new URLSearchParams({popup:storefront}), {
      method:'POST', headers:{'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.47'},
      body:JSON.stringify({email,consent:true,disclosure:info.disclosure,'cf-turnstile-response':token}),
    });
    expect((await submitPopup('popup-missing@example.test')).status).toBe(400);
    expect((await submitPopup('popup-accepted@example.test','popup-token')).status).toBe(202);
    expect((await submitPopup('popup-replayed@example.test','popup-token')).status).toBe(400);
    expect(h.f.outbound).toHaveLength(2);
    expect(await h.f.db.prepare("SELECT email,email_status FROM contacts WHERE email LIKE 'popup-%'").all().then(result=>result.results))
      .toEqual([{email:'popup-accepted@example.test',email_status:'pending'}]);
  });
  await test.step('relay confirmations suppress active signup guides and landing downloads', async () => {
    const priorAuthMail = h.f.platform.config.authMail;
    try {
      await h.f.db.prepare("INSERT INTO signup_guides(id,filename,active,created_at) VALUES('0000000000000000000000000000000000000000000000000000000000000001','relay-guide.pdf',1,1)").run();
      expect((await loadSignupDescription(h.f.platform, {includeGuide: true})).guide?.filename).toBe('relay-guide.pdf');
      Object.assign(h.f.platform.config, {authMail: {provider: 'rer', relayUrl: 'https://relay.example.test', apiKey: 'test-key', subscribeSiteKey: 'relay-site-key'}});
      expect((await loadSignupDescription(h.f.platform, {includeGuide: true})).guide).toBeNull();
    } finally {
      Object.assign(h.f.platform.config, {authMail: priorAuthMail});
    }
  });
  }finally{globalThis.fetch=original;}
 }finally{await h.close();}
});

test('security: production rejects one-sided Turnstile and publishes only the public widget key and action',async()=>{
 const {readProductionConfig}=await import('../../src/core/platform/config');
 const env={SESSION_SIGNING_KEY:'test-signing-key-at-least-32-characters',INITIAL_OPERATOR_EMAILS:'operator@example.test',CONTACT_HASH_SALT:'test-salt',MAIL_PROVIDER: 'resend', MAIL_PROVIDER_API_KEY:'test-key',MAIL_AUTH_FROM:'sender@example.test',MAIL_WEBHOOK_SECRET:'test-webhook',MAIL_WEBHOOK_ID:'test-hook',MANGO_PUBLIC_BASE_URL:'https://mango.example.test',MANGO_APP_VERSION:'test',MANGO_ALLOWED_LINK_HOSTS:'example.test',MANGO_TEST_EMAIL_ALLOWLIST:'receiver@example.test',MANGO_RECONCILIATION_INTERVAL_MINUTES:'15',MANGO_UNRESOLVED_OUTCOME_HOURS:'1',MANGO_EMAIL_HANDOFFS_PER_MINUTE:'10',MANGO_DELIVERABILITY_WINDOW_DAYS:'30'};
 const parse=(extra:object)=>readProductionConfig({...env,...extra} as Parameters<typeof readProductionConfig>[0]);
 expect(()=>parse({TURNSTILE_SITE_KEY:'site'})).toThrow(/Turnstile/);expect(()=>parse({TURNSTILE_SECRET_KEY:'secret'})).toThrow(/Turnstile/);
 expect(parse({})).not.toHaveProperty('signupTurnstile');
 const configured=parse({TURNSTILE_SITE_KEY:'site',TURNSTILE_SECRET_KEY:'secret'});expect(configured).toHaveProperty('signupTurnstile',{siteKey:'site',secretKey:'secret'});
 const h=await native();try{Object.assign(h.f.platform.config,{signupTurnstile:{siteKey:'site',secretKey:'secret'}});expect(signupDescription(h.f.platform)).toHaveProperty('turnstileSiteKey','site');expect(JSON.stringify(signupDescription(h.f.platform))).not.toContain('secret');}finally{await h.close();}
 await test.step('hosted form exposes only the public widget key and action',async()=>{
 const {createRequire}=await import('node:module');const {resolve}=await import('node:path');const require=createRequire(import.meta.url);
 const {build}=createRequire(require.resolve('wrangler'))('esbuild');
 const result=await build({stdin:{contents:`import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {SubscribePage} from './src/core/features/audience/ui/subscribe-page';export function render(info){return renderToStaticMarkup(<SubscribePage info={info}/>);}`,resolveDir:process.cwd(),sourcefile:'signup-render.tsx',loader:'tsx'},bundle:true,write:false,format:'cjs',platform:'node',jsx:'automatic',alias:{'@':resolve('src')}});
 const compiled={exports:{} as {render:(info:object)=>string}};new Function('require','module','exports',result.outputFiles[0].text)(require,compiled,compiled.exports);
 const info={sender:'Newsletter',consentText:'I agree',frequencyDisclosure:'Weekly',disclosure:'test',privacyNote:'Stored by operator'};
 expect(compiled.exports.render(info)).not.toContain('data-sitekey');
 const html=compiled.exports.render({...info,turnstileSiteKey:'public-site-key'});expect(html).toContain('data-sitekey="public-site-key"');expect(html).toContain('data-action="newsletter-signup"');
 });
});
test('security: confirmation POST preserves expiry, optout and suppression guards',async()=>{
 for(const guard of ['expiry','optout','suppression'])await test.step(`confirmation preserves ${guard} guard`,async()=>{
 const h=await native();try{
  await client(h.f)(`guard-${guard}@example.test`);const url=confirmationUrl(h.f);const app=createAudiencePublicRoutes(h.f.services.audienceService);const contact=await h.f.db.prepare('SELECT id FROM contacts').first<{id:string}>();
  if(guard==='expiry')await h.f.db.prepare('UPDATE consent_confirmations SET expires_at=?').bind(Date.now()-1).run();
  if(guard==='optout'){const action=await h.f.services.audienceService.issueUnsubscribeToken(contact!.id,'email');await h.f.services.audienceService.unsubscribeWithToken(action.token);}
  if(guard==='suppression')await h.f.services.audienceService.recordBounce({destination:`guard-${guard}@example.test`,kind:'hard',occurredAt:new Date(),providerEventId:`guard-${guard}`});
  const before=await snapshot(h.f.db);expect((await app.request(url)).status).toBe(404);expect(await snapshot(h.f.db)).toEqual(before);
  expect((await app.request(url,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"confirm":true}'})).status).toBe(404);
  expect(await h.f.db.prepare('SELECT confirmed_at FROM consent_evidence').first()).toEqual({confirmed_at:null});
  expect(await h.f.db.prepare('SELECT email_status FROM contacts').first()).toEqual({email_status:guard==='expiry'?'pending':guard==='optout'?'unsubscribed':'suppressed'});
 }finally{await h.close();}
 });
});

test('security: explicit ledger reconsent remains logged and confirmable after optout, but suppression never dispatches',async()=>{
 const h=await native();try{
  const input={contact:{email:'explicit@example.test'},channel:'email' as const,brandOrLegalSender:'Mango',messageCategory:'newsletter',frequencyDisclosure:'Weekly',destinationJurisdiction:'AU',captureMethod:'operator-recorded-affirmative-request',captureSource:'recipient-written-request',consentText:'Please resubscribe me to the weekly newsletter.',consentVersion:'v1',occurredAt:new Date(Date.now()-2000)};
  const initial=await h.f.services.audienceService.captureConsent(input);await h.f.services.audienceService.confirmConsent(initial.confirmation!.token);
  await h.f.services.audienceService.recordChannelOptOut({contactId:initial.contact.id,channel:'email',reason:'recipient-unsubscribe',occurredAt:new Date(Date.now()-1000)});
  const fresh=await h.f.services.audienceService.captureConsent({...input,occurredAt:new Date()});expect(fresh.confirmation).toBeTruthy();expect((await h.f.services.audienceService.confirmConsent(fresh.confirmation!.token)).kind).toBe('confirmed');
  await h.f.services.audienceService.recordBounce({destination:input.contact.email,kind:'hard',occurredAt:new Date(),providerEventId:'explicit-hard'});const sent=h.f.outbound.length;
  const blocked=await h.f.services.audienceService.captureConsent({...input,occurredAt:new Date(Date.now()+1)});expect(blocked.confirmation).toBeUndefined();expect(h.f.outbound).toHaveLength(sent);expect(await h.f.db.prepare('SELECT email_status FROM contacts').first()).toEqual({email_status:'suppressed'});
 }finally{await h.close();}
});

test('[CONT-027] a recipient-only unsubscribe suppression can confirm again while owner and mixed complaint blocks cannot',async()=>{
 const h=await native();try {
  const call=client(h.f),app=createAudiencePublicRoutes(h.f.services.audienceService);
  await call('returning@example.test');await h.f.services.audienceService.confirmConsent(confirmationUrl(h.f).split('/').at(-1)!);
  await h.f.services.audienceService.recordProviderSuppression({destination:'returning@example.test',channel:'email',cause:'recipient-unsubscribe',occurredAt:new Date(),providerEventId:'test-own-unsubscribe'});
  const sent=h.f.outbound.length;
  expect(await (await call('returning@example.test','192.0.2.45')).json()).toEqual({status:'confirmation-required'});
  expect(h.f.outbound).toHaveLength(sent+1);
  expect(await h.f.db.prepare('SELECT email_status FROM contacts').first()).toEqual({email_status:'suppressed'});
  const link=confirmationUrl(h.f);expect((await app.request(link)).status).toBe(200);
  expect((await app.request(link,{method:'POST',headers:{'Content-Type':'application/json'},body:'{"confirm":true}'})).status).toBe(200);
  expect(await h.f.db.prepare('SELECT email_status FROM contacts').first()).toEqual({email_status:'subscribed'});
  expect(await h.f.db.prepare('SELECT count(*) n FROM contact_suppressions').first()).toEqual({n:0});
  expect((await h.f.db.prepare("SELECT kind,delta FROM list_growth_events WHERE delta=1 ORDER BY id DESC LIMIT 1").first())).toEqual({kind:'resubscribe',delta:1});
  expect(await h.f.db.prepare("SELECT kind FROM contact_history WHERE kind='resubscribed'").first()).toEqual({kind:'resubscribed'});
  await h.f.services.audienceService.recordBounce({destination:'returning@example.test',kind:'complaint',occurredAt:new Date(),providerEventId:'test-mixed-complaint'});
  await h.f.services.audienceService.recordProviderSuppression({destination:'returning@example.test',channel:'email',cause:'recipient-unsubscribe',occurredAt:new Date(),providerEventId:'test-new-own-unsubscribe'});
  expect(await (await call('returning@example.test','192.0.2.46')).json()).toEqual({status:'confirmation-required'});
  expect(h.f.outbound).toHaveLength(sent+1);
  await h.f.services.audienceService.recordProviderSuppression({destination:'owner-blocked@example.test',channel:'email',cause:'owner-requested',occurredAt:new Date(),providerEventId:'test-owner-block'});
  expect(await (await call('owner-blocked@example.test','192.0.2.47')).json()).toEqual({status:'confirmation-required'});
  expect(h.f.outbound).toHaveLength(sent+1);
  expect(await h.f.db.prepare("SELECT count(*) n FROM contact_suppressions WHERE cause IN ('complaint','owner-requested')").first()).toEqual({n:2});
  // Owner API suppression reasons are arbitrary text; calling it an unsubscribe never grants recipient authority.
  await h.f.services.audienceService.recordProviderSuppression({destination:'owner-labelled-unsubscribe@example.test',channel:'email',cause:'recipient-unsubscribe',occurredAt:new Date(),providerEventId:'integration:test-owner:unsubscribe'});
  expect(await (await call('owner-labelled-unsubscribe@example.test','198.51.100.20')).json()).toEqual({status:'confirmation-required'});
  expect(h.f.outbound).toHaveLength(sent+1);
 }finally{await h.close();}
});

test('[CONT-027] repeated public requests share the durable UTC destination allowance across restart and reopen on a new database day',async()=>{
 const h=await native();try {
  const {contact}=await h.f.services.audienceService.ensureContact({email:'daily-return@example.test'},new Date(Date.now()-2000));
  await h.f.services.audienceService.recordChannelOptOut({contactId:contact.id,channel:'email',reason:'recipient-unsubscribe',occurredAt:new Date(Date.now()-1000)});
  // One hour, one address, one mail, also for requests at the same moment. Each later request comes after that hour.
  const nextHour=()=>h.f.db.prepare('UPDATE audience_signup_requests SET created_at=created_at-3600000').run();
  for(let request=0;request<4;request++) {
   for(const response of await Promise.all([1,2].map(visitor=>client(h.f)('daily-return@example.test',`198.51.${99+visitor}.${request+1}`)))) {
    expect(response.status).toBe(202);expect(await response.json()).toEqual({status:'confirmation-required'});
   }
   expect(h.f.outbound).toHaveLength(Math.min(request+1,3));
   await nextHour();
  }
  const restarted=await h.restart();
  expect((await client(restarted)('daily-return@example.test','198.51.100.10')).status).toBe(202);expect(restarted.outbound).toHaveLength(0);
  const current=await restarted.db.prepare("SELECT CAST(strftime('%s','now') AS INTEGER)/86400 AS day").first<{day:number}>();
  // Reopen from the same persisted state a prior UTC day leaves behind.
  await restarted.db.prepare("UPDATE oa_limits SET window=? WHERE key LIKE 'signup-email:%'").bind(current!.day-1).run();
  expect((await client(restarted)('daily-return@example.test','198.51.100.11')).status).toBe(202);expect(restarted.outbound).toHaveLength(1);
  expect(await restarted.db.prepare("SELECT window,count FROM oa_limits WHERE key LIKE 'signup-email:%'").first()).toEqual({window:current!.day,count:1});
  expect(await restarted.db.prepare('SELECT email_status FROM contacts').first()).toEqual({email_status:'unsubscribed'});
  // Every +tag reaches one mailbox, so all of them together get its three confirmations a day.
  const uses=()=>restarted.db.prepare('SELECT count(*) n FROM signup_form_uses').first('n');
  const view=await recordSignupFormView(restarted.db,new Request('https://mango.example.test/subscribe'),{embedded:false});
  for(const [index,tag] of ['','+one','+two','+three','+four'].entries()){
   expect((await client(restarted)(`tagged${tag}@example.test`,`198.51.103.${index+1}`,{formReceipt:view!.receipt})).status).toBe(202);
   expect(restarted.outbound).toHaveLength(1+Math.min(index+1,3));
   if(!index)expect(await uses()).toBe(1);
  }
  // The trace only asks whether a form was posted exactly once, so repeats stop adding rows.
  expect(await uses()).toBe(2);
  expect((await client(restarted)('untagged@example.test','198.51.103.9')).status).toBe(202);expect(restarted.outbound).toHaveLength(5);
  // Erasing one of them leaves no counter of that mailbox behind.
  const tagged=await restarted.db.prepare("SELECT id FROM contacts WHERE email='tagged+one@example.test'").first<{id:string}>();
  const counters=()=>restarted.db.prepare("SELECT count(*) n FROM oa_limits WHERE key LIKE 'signup-email:%'").first('n');
  expect(await counters()).toBe(3);
  await eraseFixture(restarted,tagged!.id);
  expect(await counters()).toBe(2);
 }finally{await h.close();}
});
