import {expect} from '@playwright/test';
import type {native} from './native';
import {createApp,createAppServices} from '../../src/core/app/app';
import {createWorker} from '../../src/core/app/worker';
import {createRerAdapter} from '../../src/core/platform/adapters/rer';
import {pacedAdapter} from '../../src/core/features/lifecycle/transport-pacing';
import {resumeSignupConfirmations} from '../../src/core/features/audience/confirmation-resume';

/** Two readers sign up within the gap between two mails, and the Worker restarts before the second mail. */
export async function waitingConfirmations(h:Awaited<ReturnType<typeof native>>) {
  const paced=(f:typeof h.f)=>{
    f.platform.mailer=pacedAdapter(f.platform.mailer,f.platform.database,f.platform.config);
    f.services=createAppServices(f.platform);
    const app=createApp(f.bindings,f.platform,undefined,true);
    return (path:string,body?:unknown)=>app.fetch(new Request(f.platform.config.publicBaseUrl.origin+path,{method:body?'POST':'GET',
      headers:{'Content-Type':'application/json','CF-Connecting-IP':'192.0.2.45'},...(body?{body:JSON.stringify(body)}:{})}),f.bindings);
  };
  let call=paced(h.f);
  const {disclosure}=await (await call('/subscribe/info')).json() as {disclosure:string};
  const signup=(email:string)=>call('/subscribe',{email,consent:true,disclosure});
  const first='waiting-first@example.test',second='waiting-second@example.test',refused='waiting-refused@example.test';
  const mails=(f:typeof h.f,email:string)=>f.outbound.filter(mail=>mail.to.includes(email));
  expect((await signup(first)).status).toBe(202);expect((await signup(second)).status).toBe(202);
  expect([mails(h.f,first).length,mails(h.f,second).length]).toEqual([1,0]);

  const f=await h.restart();call=paced(f);
  const cron=()=>resumeSignupConfirmations(f.platform,async()=>f.services.audienceService);
  await Promise.all([cron(),cron()]);
  expect((await signup(second)).status).toBe(202);await cron();
  expect(mails(f,first)).toHaveLength(0);expect(mails(f,second)).toHaveLength(1);
  const link=new URL(mails(f,second)[0].text.match(/https:\/\/\S+/)![0]);
  expect((await call(link.pathname,{confirm:true})).status).toBe(200);
  expect(await f.db.prepare('SELECT email_status FROM contacts WHERE email=?').bind(second).first()).toEqual({email_status:'subscribed'});

  // After a refusal for good the reader can try again an hour later, as the page says.
  const gap=async()=>{const pace=await f.db.prepare('SELECT max(next_at) due FROM provider_pacing').first<{due:number}>();await new Promise(resolve=>setTimeout(resolve,Math.max(0,pace!.due-Date.now())+20));};
  await gap();f.respondToSend(()=>Response.json({name:'validation_error'},{status:422}));
  expect((await signup(refused)).status).toBe(202);
  f.respondToSend();await gap();await cron();
  expect((await signup(refused)).status).toBe(202);expect(mails(f,refused)).toHaveLength(0);
  // Move the refused request and its pending confirmation to the hour before.
  const {id}=(await f.db.prepare("SELECT id FROM audience_signup_requests WHERE status='unsent'").first<{id:string}>())!,earlier=`${id}_earlier`;
  await f.db.batch([f.db.prepare('PRAGMA defer_foreign_keys=ON'),
    f.db.prepare('UPDATE audience_signup_requests SET id=?,created_at=created_at-3600000 WHERE id=?').bind(earlier,id),
    f.db.prepare('UPDATE consent_evidence SET id=? WHERE id=?').bind(earlier,id),
    f.db.prepare('UPDATE consent_capture_metadata SET id=? WHERE id=?').bind(earlier,id),
    f.db.prepare('UPDATE contact_history SET id=replace(id,?,?) WHERE instr(id,?)=1').bind(id,earlier,id),
    f.db.prepare('UPDATE signup_form_captures SET evidence_id=? WHERE evidence_id=?').bind(earlier,id),
    f.db.prepare('UPDATE consent_confirmations SET id=?,consent_evidence_id=? WHERE consent_evidence_id=?').bind(`${earlier}_confirmation`,earlier,id),
    f.db.prepare('UPDATE consent_handoff_claims SET id=? WHERE id=?').bind(`${earlier}_confirmation`,`${id}_confirmation`)]);
  expect((await signup(refused)).status).toBe(202);expect(mails(f,refused)).toHaveLength(1);

  // The owner then moves sign-up mail to RER's relay, which mails only a reader who passes its check on the form.
  const waiting='waiting-switch@example.test',stopped='waiting-stopped@example.test',unclear='waiting-unclear@example.test',held=[stopped,unclear,waiting];
  await gap();f.respondToSend(()=>new Response('',{status:500}));expect((await signup(unclear)).status).toBe(202);f.respondToSend();
  for(const email of [waiting,stopped])expect((await signup(email)).status).toBe(202);
  const statuses=async()=>(await f.db.prepare(`SELECT e.destination||' '||r.status state FROM audience_signup_requests r JOIN consent_evidence e ON e.id=r.id
    WHERE e.destination IN (?,?,?) ORDER BY e.destination,r.created_at`).bind(...held).all<{state:string}>()).results.map(row=>row.state);
  expect(await statuses()).toEqual([`${stopped} deferred`,`${waiting} deferred`,`${unclear} failed`]);
  // This one's Worker stopped before any handoff, more than a week ago.
  await f.db.batch(["audience_signup_requests SET status='sending',created_at=created_at",'consent_evidence SET occurred_at=occurred_at'].map(change=>
    f.db.prepare(`UPDATE ${change}-8*86400000 WHERE id=(SELECT id FROM consent_evidence WHERE destination=?)`).bind(stopped)));
  const network=globalThis.fetch,asked:string[]=[],authMail={provider:'rer' as const,apiKey:'test-key',relayUrl:'https://relay.example.test',subscribeSiteKey:'relay-site-key'};
  globalThis.fetch=async(url,init)=>{
    if(new URL(url instanceof Request?url.url:String(url)).hostname!=='relay.example.test')return network(url,init);
    const body=JSON.parse(String(init!.body));
    if(String(url).endsWith('/check'))return Response.json({checked:true,check:`pass for ${body.email}`});
    if(!String(url).endsWith('/confirm'))return Response.json({state:'none'});
    expect(body).toEqual({email:body.email,list:'newsletter',check:`pass for ${body.email}`});
    asked.push(body.email);return Response.json({accepted:true},{status:202});
  };
  try {
    Object.assign(f.platform.config,{authMail});
    f.platform.confirmationMailer=createRerAdapter({mailProviderApiKey:'test-key',mailRelayUrl:authMail.relayUrl,mailAuthFrom:'offers@example.test',authMail});
    const info=await (await call('/subscribe/info')).json() as {disclosure:string};
    const again=(email:string)=>call('/subscribe',{email,consent:true,disclosure:info.disclosure,'cf-turnstile-response':'token'});
    // The first one comes back before the next Cron tick, the others after it.
    expect((await again(waiting)).status).toBe(202);expect(asked).toEqual([waiting]);
    const ticks:Promise<unknown>[]=[];
    createWorker(()=>f.platform).scheduled!({cron:'* * * * *',scheduledTime:Date.now(),noRetry(){}} as never,f.bindings as never,{waitUntil:(tick:Promise<unknown>)=>ticks.push(tick)} as never);
    await Promise.all(ticks);
    expect(await statuses()).toEqual([`${stopped} unsent`,`${waiting} unsent`,`${waiting} sent`,`${unclear} failed`]);
    expect((await again(stopped)).status).toBe(202);expect((await again(unclear)).status).toBe(202);
    expect(asked).toEqual([waiting,stopped]);expect(held.map(email=>mails(f,email).length)).toEqual([0,0,0]);

    // Work after the answer that fails before it recorded anything is counted for the owner two minutes later, once.
    const failures=async()=>(await f.db.prepare("SELECT COALESCE(SUM(refusals),0) n FROM signup_refusal_hours WHERE reason='delivery-failed'").first<{n:number}>())!.n;
    const answered=async()=>(await f.db.prepare("SELECT key FROM oa_limits WHERE key GLOB 'signup-answered:*'").all<{key:string}>()).results.map(row=>row.key);
    const resume=()=>resumeSignupConfirmations(f.platform,async()=>f.services.audienceService);
    const lost='waiting-lost@example.test',before=await failures();
    expect(await answered()).toEqual([]);
    await f.db.exec("CREATE TRIGGER lose_signup BEFORE INSERT ON audience_signup_requests BEGIN SELECT RAISE(ABORT,'synthetic loss'); END");
    expect((await again(lost)).status).toBe(202);
    await f.db.exec('DROP TRIGGER lose_signup');
    expect(await answered()).toEqual([expect.stringMatching(/^signup-answered:hosted:[0-9A-Z]{26}$/)]);
    await resume();expect(await failures()).toBe(before);
    await f.db.exec("UPDATE oa_limits SET window=window-180 WHERE key GLOB 'signup-answered:*'");
    await Promise.all([resume(),resume()]);await resume();
    expect([await failures(),await answered(),asked]).toEqual([before+1,[],[waiting,stopped]]);
    // So is one whose Worker stopped between its claim and its record. It ends, so the reader can ask again.
    const claimed=(id:string,age:number)=>f.db.prepare("INSERT INTO audience_signup_requests(id,destination_hash,status,created_at) VALUES(?,'interrupted','sending',?)").bind(id,Date.now()-age);
    await f.db.batch([claimed('interrupted-now',1000),claimed('interrupted',180000)]);
    await Promise.all([resume(),resume()]);await resume();
    expect(await failures()).toBe(before+2);
    expect((await f.db.prepare("SELECT id,status FROM audience_signup_requests WHERE destination_hash='interrupted' ORDER BY id").all()).results)
      .toEqual([{id:'interrupted',status:'unsent'},{id:'interrupted-now',status:'sending'}]);
  } finally {globalThis.fetch=network;}
}
