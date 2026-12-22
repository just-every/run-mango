import {expect} from '@playwright/test';
import type {native} from './native';
import {createApp,createAppServices} from '../../src/core/app/app';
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
}
