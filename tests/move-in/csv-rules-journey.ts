import {expect, type Page, type TestInfo} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {openPage} from '../support/navigation';
import type {ImportInput} from '../../src/core/features/audience/import-types';
import {providerEdge} from '../go-live/edge';
import {eventSigner} from '../go-live/sendgrid-events';
import {json, type Installation} from '../go-live/harness';
import {consentEvidence, installation, record} from './support';

const email = (n:number) => `synthetic-mango-${n}`+'@'+'example.test';
const phone = (n:number) => '+6149157'+String(n).padStart(4,'0');
const at = '2026-02-01T09:00:00Z', confirmed = '2026-02-01T09:05:00Z';

async function settle(site:Installation,cookie:string,job:any,action='resume') {
  for(let step=0; ['queued','applying','undoing'].includes(job.state)&&step<60;step++) {
    ({job}=await json(await site.call(`/api/audience/imports/${job.id}/${action}`,{method:'POST',cookie,body:{}}),200));
  }
  expect(['completed','undone']).toContain(job.state);
  return job;
}
async function apply(site:Installation,cookie:string,input:ImportInput) {
  const preview=await json(await site.call('/api/audience/import-preview',{method:'POST',cookie,body:input}),200);
  let {job}=await json(await site.call('/api/audience/imports',{method:'POST',cookie,body:{fingerprint:preview.fingerprint}}),200);
  job=await settle(site,cookie,job);
  return {preview,job};
}
async function detail(site:Installation,cookie:string,address:string) {
  const found=await json(await site.call('/api/contacts/search?address='+encodeURIComponent(address),{cookie}),200);
  expect(found.contacts).toHaveLength(1);
  return json(await site.call('/api/contacts/'+found.contacts[0].id,{cookie}),200);
}
const dataTables=['contacts','contact_email_addresses','contact_phones','consent_evidence','consent_capture_metadata','audience_import_observations','contact_history'];
async function saved(site:Installation) {
  return Object.fromEntries(await Promise.all(dataTables.map(async table=>[table,await site.rows(`SELECT * FROM ${table} ORDER BY id`)])));
}
async function report(site:Installation,cookie:string,id:string,expected:number[]) {
  const texts:string[]=[];
  for(let read=0;read<2;read++) {
    const response=await site.call(`/api/audience/imports/${id}/report`,{cookie});
    expect(response.status).toBe(200);
    const text=await response.text();texts.push(text);
    const heading=text.split('\n').indexOf('| Input | Created | Updated | Rejected | Other |');
    expect(heading).toBeGreaterThan(0);
    expect(text.split('\n')[heading+2].split('|').slice(1,-1).map(value=>Number(value.trim()))).toEqual(expected);
  }
  expect(texts[1]).toBe(texts[0]);
  return texts[0];
}

const attested=(files:ImportInput['files']):ImportInput=>({consent:{...consentEvidence,consentText:'',consentVersion:''},files,attestations:files.filter(file=>file.preset==='mailchimp-subscribed').map(file=>({nonce:crypto.randomUUID(),sourceKey:'mailchimp-subscribed:'+file.name,
  typedSource:'Mailchimp — '+file.name,answers:{brand:'yes',category:'yes',frequency:'yes',jurisdiction:'yes',wording:'yes',notPurchased:'yes'}}))});

/** Any column, file or earlier import that says stop beats the preset, and only a source that says "unsubscribed" records the person's own opt-out. */
async function restrictionSignals(site:Installation,cookie:string) {
  const file=(name:string,preset:string,...lines:string[])=>({name,preset,csv:lines.join('\n')}),head='Email Address,Phone Number',quiet=file('quiet.csv','mailchimp-non-subscribed',head,`${email(606)},${phone(606)}`);
  const check=async(expected:Array<[number,string,string[]]>)=>{for(const [n,status,reasons] of expected) {
    const rows=await site.rows(`SELECT c.email_status AS status,o.channel||' '||o.reason AS reason FROM contacts c LEFT JOIN mango_audience_hashes h ON h.contact_id=c.id LEFT JOIN surviving_opt_outs o ON o.destination_hash=h.destination_hash WHERE c.email='${email(n)}'`);
    expect([n,rows[0]?.status,[...new Set(rows.flatMap(row=>row.reason?.split(':')[0]??[]))].sort()]).toEqual([n,status,reasons]);
  }};
  await apply(site,cookie,attested([file('signals.csv','mailchimp-subscribed',head+',OPTIN_TIME,Marketing Status,UNSUB_TIME,CLEAN_TIME',
    `${email(601)},,${at},,,`,`${email(602)},,${at},Unsubscribed,,`,`${email(603)},,${at},,${confirmed},`,`${email(604)},${phone(604)},${at},,,`,`${email(605)},,${at},,,`,`${email(608)},,${at},,,${confirmed}`),
    quiet,file('cleaned.csv','mailchimp-cleaned',head,`${email(607)},`)]));
  await check([[601,'subscribed',[]],[602,'unsubscribed',['email import-unsubscribed']],[603,'unsubscribed',['email import-unsubscribed']],[608,'suppressed',['email import-suppressed']]]);
  // A changed or short phone never loses the opt-out, an unchanged row keeps another file's SMS opt-out, and a block does not hide an unsubscribe.
  const later=await apply(site,cookie,{files:[quiet,file('left.csv','mailchimp-unsubscribed',head,`${email(604)},${phone(614)}`,`${email(605)},+61491`,`${email(607)},`),
    file('texts.csv','csv-non-subscribed','email,phone,sms_status',`${email(606)},${phone(606)},unsubscribed`),file('sheet.csv','csv-unsubscribed','email,status',`${email(609)},pending`,`${email(610)},`)]});
  expect(later.preview.counts.rejected).toBe(0);
  expect(later.preview.warnings.filter((warning:string)=>warning.endsWith('it stays a profile field only.'))).toHaveLength(2);
  await check([[604,'unsubscribed',['email import-unsubscribed']],[605,'unsubscribed',['email import-unsubscribed']],[606,'non-subscribed',['sms import-unsubscribed']],
    [607,'suppressed',['email import-suppressed','email import-unsubscribed']],[609,'unsubscribed',['email import-suppressed']],[610,'unsubscribed',['email import-unsubscribed']]]);
  // Another list may write the same address with the person's name, or its accented domain the other way.
  await apply(site,cookie,{files:[file('accent.csv','mailchimp-unsubscribed',head,'synthetic-mango-611@b\u00fccher.example,')]});
  const spelled=await apply(site,cookie,attested([file('spelled.csv','mailchimp-subscribed',head+',OPTIN_TIME',`Reader <${email(610)}>,,${at}`,`synthetic-mango-611@xn--bcher-kva.example,,${at}`)]));
  expect(spelled.preview.counts.rejected).toBe(0);
  expect((await site.rows("SELECT email_status FROM contacts WHERE email LIKE '%synthetic-mango-610@%' OR email LIKE '%synthetic-mango-611@%'")).map(row=>row.email_status)).toEqual(['unsubscribed','unsubscribed']);
  // beehiiv calls a reader who unsubscribed Inactive. In Omnisend's export the word says nothing of the kind.
  await apply(site,cookie,{files:[file('beehiiv.csv','beehiiv','email,status',`${email(611)},Inactive`,`${email(612)},Pending`),file('omnisend.csv','omnisend','email,status',`${email(613)},inactive`)]});
  await check([[611,'unsubscribed',['email import-unsubscribed']],[612,'non-subscribed',[]],[613,'non-subscribed',[]]]);
  // A shop's own list: the owner attests to recorded opt-ins. A stop, a refusal or an unreadable status in the row wins, and one date used twice is no confirmation.
  const own=file('own.csv','csv-subscribed','email,status,optin_time,capture_method,opt_out_date,accepts_marketing',...[[621,'subscribed','',''],[622,'subscribed',confirmed,''],[623,'subscribed','','no'],[624,'subscribed','',''],[624,'please remove me','','']].map(([n,status,stop,accepts])=>[email(Number(n)),status,at,'store form',stop,accepts].join()));
  const twice={...own,mapping:{confirmed_at:'optin_time'}},statement={nonce:crypto.randomUUID(),sourceKey:'csv-subscribed:own.csv',typedSource:'CSV — own.csv',answers:{brand:'yes',category:'yes',frequency:'yes',jurisdiction:'yes',wording:'yes',notPurchased:'yes'}} as const;
  const unanswered=await json(await site.call('/api/audience/import-preview',{method:'POST',cookie,body:{consent:consentEvidence,files:[twice]}}),200);
  expect(unanswered.rows.filter((row:any)=>!row.reason&&row.status==='subscribed')).toEqual([]);
  await apply(site,cookie,{consent:consentEvidence,files:[twice],attestations:[statement]});
  await check([[621,'subscribed',[]],[622,'unsubscribed',['email import-unsubscribed']],[623,'non-subscribed',[]],[624,'non-subscribed',[]]]);
  expect((await detail(site,cookie,email(621))).consent).toMatchObject([{channel:'email',occurredAt:new Date(at).toISOString(),confirmedAt:null}]);
}

/** Mailchimp's own audience files, large enough for the stepped path, then a later export with one file unchanged. */
async function mailchimpFilesJourney(site:Installation,cookie:string) {
  const columns='Email Address,First Name,Phone Number,"What do you cook?",MEMBER_RATING,OPTIN_TIME,LAST_CHANGED,TAGS';
  const reader=(n:number,call='',tags='')=>`${email(n)},Reader ${n},${call},"Bread, Cakes",4,${at},${at},${tags}`;
  const readers=Array.from({length:120},(_,index)=>reader(400+index,'',index?'':'"""Gift buyer, Christmas"",""VIP"""'));
  // One household shares a number and one person typed a local one: neither may lose the person or an opt-out.
  readers.push(reader(520,phone(520)),reader(521,phone(520)),reader(522,'0491 570 006'));
  const left=[columns+',UNSUB_TIME',reader(530,'0491 570 007')+`,${confirmed}`].join('\n'),raffle=[columns,reader(401)].join('\n');
  const subscribed='subscribed_email_audience_export_a1.csv',files=(...added:string[]):ImportInput['files']=>[
    {name:subscribed,preset:'mailchimp-subscribed',csv:[columns,...readers,...added].join('\n')},
    {name:'unsubscribed_email_audience_export_a1.csv',preset:'mailchimp-unsubscribed',csv:left},
    {name:'tag_raffle.csv',preset:'mailchimp-non-subscribed',csv:raffle}];
  const status=async(n:number)=>(await site.rows(`SELECT email_status FROM contacts WHERE email='${email(n)}'`) as any[])[0]?.email_status;
  const unanswered=await json(await site.call('/api/audience/import-preview',{method:'POST',cookie,body:{files:files()}}),200);
  expect(unanswered.rows.filter((row:any)=>row.status==='subscribed')).toEqual([]);
  const before=await site.count('contacts'),first=await apply(site,cookie,attested(files()));
  expect(first.preview.counts).toMatchObject({input:125,created:124,rejected:0,unsubscribed:1});
  expect(await site.count('contacts')).toBe(before+124);
  for(const [n,expected] of [[400,'subscribed'],[401,'non-subscribed'],[520,'subscribed'],[521,'subscribed'],[522,'subscribed'],[530,'unsubscribed']] as const)expect(await status(n),String(n)).toBe(expected);
  const [profile]=await site.rows(`SELECT detail FROM contact_history JOIN contacts ON contacts.id=contact_history.contact_id WHERE kind='incumbent-profile' AND email='${email(400)}'`) as any[];
  expect(JSON.parse(profile.detail)).toMatchObject({tags:['Gift buyer, Christmas','VIP'],fields:{'what do you cook?':'Bread, Cakes',member_rating:'4'}});
  // An audience file holds no activity: its no-history window starts once, when the stepped import ends.
  expect(await site.rows("SELECT entity_id FROM lifecycle_audit_entries WHERE action='import.completed'")).toEqual([{entity_id:first.job.id}]);
  await report(site,cookie,first.job.id,[125,124,0,0,1]);
  const later=await apply(site,cookie,attested(files(reader(540))));
  expect(later.preview.counts).toMatchObject({created:1,updated:0,rejected:0,unchanged:124});
  expect(await status(401)).toBe('non-subscribed');
}

/** Kit's status files: the owner's word makes confirmed readers mailable, nothing loosens a restriction, and a
 * later export brings only what changed although Kit gives no consent time. */
async function kitFilesJourney(site:Installation,cookie:string) {
  const fixtures=['confirmed','unconfirmed','unsubscribed','complained','bounced','blocked'];
  const texts=await Promise.all(fixtures.map(name=>readFile(new URL(`../audience-import/fixtures/source-b-${name}.csv`,import.meta.url),'utf8')));
  const kit=(exportCreatedAt:string|undefined,...added:string[]):ImportInput=>{
    const files=[...fixtures.map((name,index)=>({name:`kit-${name}.csv`,preset:'kit',csv:texts[index]})),
      {name:'kit-everyone.csv',preset:'kit',csv:['First name,Email address,Created date and time,Status,Tags,Country,school,last_name',
        `Ana,${email(701)},2021-03-01 10:00:00,Confirmed,"Free planner, Leaders",New Zealand,"St Mary's, Karori","Walker, Jr"`,
        `Ben,${email(702)},2021-03-01 10:00:00,Confirmed,,Canada,,`,`Cy,${email(703)},2021-03-01 10:00:00,Cancelled,,,,`,`Di,${email(704)},2021-03-01 10:00:00,Paused,,,,`,...added].join('\n')}];
    return {files,consent:{...consentEvidence,destinationJurisdiction:'New Zealand, Australia',consentText:'',consentVersion:''},attestations:[files[0],files[6]].map(file=>({nonce:crypto.randomUUID(),sourceKey:'kit:'+file.name,
      typedSource:'Kit — '+file.name,exportCreatedAt,answers:{brand:'yes',category:'yes',frequency:'yes',jurisdiction:'yes',wording:'yes',notPurchased:'yes'}}))};
  };
  const preview=async(input:ImportInput)=>json(await site.call('/api/audience/import-preview',{method:'POST',cookie,body:input}),200);
  const subscribed=(review:any)=>review.rows.filter((row:any)=>row.status==='subscribed').map((row:any)=>row.email).sort();
  // Only files that hold confirmed people ask for the owner's word, and it needs the time of the export.
  const unanswered=await preview({...kit(undefined),attestations:undefined});
  expect(unanswered.attestationSources.map((source:any)=>source.sourceName)).toEqual(['Kit — kit-confirmed.csv','Kit — kit-everyone.csv']);
  expect(subscribed(unanswered)).toEqual([]);expect(subscribed(await preview(kit(undefined)))).toEqual([]);
  const first=await apply(site,cookie,kit(new Date(Date.now()-86400000).toISOString()));
  expect(first.preview.counts).toMatchObject({input:10,created:10,rejected:0,unsubscribed:2,suppressed:3});
  const status=Object.fromEntries((await site.rows("SELECT email,email_status FROM contacts WHERE email LIKE 'export-%' OR email LIKE 'synthetic-mango-70%'") as any[]).map(row=>[row.email,row.email_status]));
  const kitPerson=(name:string)=>status[`export-${name}`+'@'+'example.test'];
  expect(fixtures.map(kitPerson)).toEqual(['subscribed','pending','unsubscribed','suppressed','suppressed','suppressed']);
  expect([701,702,703,704].map(n=>status[email(n)])).toEqual(['subscribed','non-subscribed','unsubscribed','non-subscribed']);
  const [profile]=await site.rows(`SELECT detail FROM contact_history JOIN contacts ON contacts.id=contact_history.contact_id WHERE kind='incumbent-profile' AND email='${email(701)}'`) as any[];
  // The saved name is the whole one, as from every tool. A first_name property reads the imported first name.
  expect(await site.rows(`SELECT display_name FROM contacts WHERE email='${email(701)}'`)).toEqual([{display_name:'Ana Walker, Jr'}]);
  expect(JSON.parse(profile.detail)).toMatchObject({tags:['Free planner','Leaders'],fields:{'first name':'Ana',school:"St Mary's, Karori",last_name:'Walker, Jr','created date and time':'2021-03-01 10:00:00'}});
  expect(await site.rows(`SELECT entity_id FROM lifecycle_audit_entries WHERE operation_key LIKE 'kit-import-completed:%'`)).toEqual([{entity_id:first.job.id}]);
  const later=await apply(site,cookie,kit(new Date(Date.now()-3600000).toISOString(),`Eve,${email(705)},2026-10-01 10:00:00,Confirmed,,,,`));
  expect(later.preview.counts).toMatchObject({created:1,updated:0,rejected:0,unchanged:10});
  expect(later.preview.stopsMail).toBeUndefined();
  // Local time typed where UTC belongs is still to come: the preview says who would stop getting mail, and why.
  const early=await preview(kit(new Date(Date.now()+13*3600000).toISOString()));
  expect(early.stopsMail).toBe(2);
  expect(early.attestationSources.map((source:any)=>source.reason)).toEqual(['source-evidence-time-in-future','source-evidence-time-in-future']);
}

/** Real CSV doors: canonical update, stable replay, per-row consent, restrictions and undo. */
export async function csvRulesJourney(page:Page,info:TestInfo) {
  const edge=await providerEdge(),site=await installation(edge,eventSigner(),{sms:true});
  try {
    const cookie=await site.open();
    // The first file owns this native identity; a different file updates its canonical match.
    await apply(site,cookie,{files:[{name:'synthetic-mango-original.csv',preset:'csv-non-subscribed',csv:`email,phone,first name\n${email(201)},${phone(201)},Original`} ]});
    const original=await detail(site,cookie,email(201));
    const input:ImportInput={files:[{name:'synthetic-mango-update.csv',preset:'csv-non-subscribed',csv:[
      'email,phone,first name',`  ${email(201).toUpperCase()}  ,+61 (491) 570-201,Updated`,
      `${email(202)},${phone(202)},Created`,'not-an-address,,Rejected email',',invalid,Rejected phone',
      `${email(201)},${phone(201)},Updated`,
    ].join('\n')}]};
    const update=await apply(site,cookie,input);
    expect(update.preview.counts).toMatchObject({input:5,created:1,updated:1,rejected:2});
    expect(await site.count('contacts')).toBe(2);
    const updated=await detail(site,cookie,email(201));
    expect(updated.contact).toMatchObject({id:original.contact.id,email:email(201),displayName:'Updated',emailStatus:'non-subscribed',smsStatus:'non-subscribed'});
    expect(updated.phones).toMatchObject([{phoneE164:phone(201),contactId:original.contact.id}]);
    expect(updated.phones).toHaveLength(1);expect(updated.emails).toHaveLength(1);
    const reconciliation=await report(site,cookie,update.job.id,[5,1,1,2,1]);
    expect(reconciliation).toContain('| synthetic-mango-update.csv | 4 | non-subscribed | Email must be a valid address. |');
    expect(reconciliation).toContain('| synthetic-mango-update.csv | 5 | non-subscribed | Phone numbers must be supplied in E.164 form, including the country calling code. |');
    const rowOutcomes=reconciliation.split('\n').filter(line=>line.startsWith('| synthetic-mango-update.csv |')).map(line=>line.split('|').at(-2)?.trim());
    expect(rowOutcomes).toEqual(['updated','created','rejected','rejected','skipped']);
    const before=await saved(site),retried=await apply(site,cookie,input);
    expect(retried.job.id).toBe(update.job.id);expect(await saved(site)).toEqual(before);
    const undone=await json(await site.call(`/api/audience/imports/${update.job.id}/undo`,{method:'POST',cookie,body:{}}),200);
    expect((await settle(site,cookie,undone.job,'undo')).state).toBe('undone');
    const restored=await detail(site,cookie,email(201));expect(restored.contact).toEqual(original.contact);
    expect(restored.phones).toEqual(original.phones);expect(restored.emails).toEqual(original.emails);
    expect((await json(await site.call('/api/contacts/search?address='+encodeURIComponent(email(202)),{cookie}),200)).contacts).toEqual([]);

    // A generic file has no incumbent permission: only the row with its own two original times qualifies.
    const consentInput:ImportInput={consent:consentEvidence,files:[{name:'synthetic-mango-unnamed.csv',preset:'csv-subscribed',csv:[
      'email,phone,first name,OPTIN_TIME,CONFIRM_TIME,sms_status',
      `${email(211)},${phone(211)},Confirmed,${at},${confirmed},subscribed`,
      `${email(212)},${phone(212)},No confirmation,${at},,subscribed`,
      `${email(213)},${phone(213)},No optin,,${confirmed},subscribed`,
      `${email(214)},${phone(214)},No times,,,subscribed`,
      `${email(215)},${phone(215)},Reversed,${confirmed},${at},subscribed`,
    ].join('\n')}]};
    const consent=await apply(site,cookie,consentInput);
    expect(consent.preview.counts).toMatchObject({input:5,created:4,updated:0,rejected:1});
    for(const n of [211,212,213,214]) {
      const current=await detail(site,cookie,email(n));
      expect(current.contact).toMatchObject({emailStatus:n===211?'subscribed':'non-subscribed',smsStatus:'non-subscribed'});
      expect(current.phones).toMatchObject([{channelStatus:'non-subscribed'}]);
      if(n===211)expect(current.consent).toMatchObject([{channel:'email',occurredAt:new Date(at).toISOString(),confirmedAt:new Date(confirmed).toISOString()}]);
      else expect(current.consent).toEqual([]);
    }
    expect((await json(await site.call('/api/contacts/search?address='+encodeURIComponent(email(215)),{cookie}),200)).contacts).toEqual([]);
    await report(site,cookie,consent.job.id,[5,4,0,1,0]);
    expect(await site.count('consent_attestations')).toBe(0);

    // Both recorded channels: every incoming state faces independently seeded opt-out or suppression.
    const states=['subscribed','pending','non-subscribed','unsubscribed','suppressed'];
    const cases=['email','sms'].flatMap(channel=>['unsubscribed','suppressed'].flatMap(block=>states.map(incoming=>({channel,block,incoming})))).map((row,index)=>({...row,n:301+index}));
    const initial:ImportInput={files:[{name:'synthetic-mango-restrictions.csv',preset:'csv-non-subscribed',csv:[
      'email,phone,email_status,sms_status',...cases.map(row=>`${email(row.n)},${phone(row.n)},${row.channel==='email'?row.block:'non-subscribed'},${row.channel==='sms'?row.block:'non-subscribed'}`),
    ].join('\n')}]};
    await apply(site,cookie,initial);
    const header='email,phone,email_status,sms_status,OPTIN_TIME,CONFIRM_TIME,sms_occurred_at,sms_confirmed_at,sms_brand,sms_program,sms_category,sms_frequency,sms_jurisdiction,sms_consent_text,sms_consent_version,sms_capture_method,sms_capture_source';
    const incoming:ImportInput={consent:consentEvidence,files:[{name:'synthetic-mango-attempts.csv',preset:'csv-subscribed',csv:[header,...cases.map(row=>[
      email(row.n),phone(row.n),row.channel==='email'?row.incoming:'subscribed',row.channel==='sms'?row.incoming:'subscribed',at,confirmed,at,confirmed,
      'Mango Garden','Garden texts','newsletter','Monthly','AU','Send monthly garden updates','synthetic-mango-v1','csv-import','Original sheet',
    ].join(','))].join('\n')}]};
    const restrictions=await apply(site,cookie,incoming);
    expect(restrictions.preview.counts).toMatchObject({input:20,created:0,updated:20,rejected:0});
    const outcomes=[];
    for(const row of cases) {
      const current=await detail(site,cookie,email(row.n));
      const blocked=row.block==='suppressed'||row.incoming==='suppressed'?'suppressed':'unsubscribed';
      expect(current.contact).toMatchObject({emailStatus:row.channel==='email'?blocked:'subscribed',smsStatus:row.channel==='sms'?blocked:'subscribed'});
      expect(current.emails).toMatchObject([{channelStatus:row.channel==='email'?blocked:'subscribed'}]);
      expect(current.phones).toMatchObject([{channelStatus:row.channel==='sms'?blocked:'subscribed'}]);
      outcomes.push({channel:row.channel,before:row.block,incoming:row.incoming,after:blocked});
    }
    const held=await site.rows('SELECT * FROM surviving_opt_outs ORDER BY id'),suppressed=await site.rows('SELECT * FROM contact_suppressions ORDER BY id');
    const undo=await json(await site.call(`/api/audience/imports/${restrictions.job.id}/undo`,{method:'POST',cookie,body:{}}),200);
    expect((await settle(site,cookie,undo.job,'undo')).state).toBe('undone');
    expect(await site.rows('SELECT * FROM surviving_opt_outs ORDER BY id')).toEqual(held);
    expect(await site.rows('SELECT * FROM contact_suppressions ORDER BY id')).toEqual(suppressed);
    for(const row of cases) {
      const current=await detail(site,cookie,email(row.n));
      const blocked=row.block==='suppressed'||row.incoming==='suppressed'?'suppressed':'unsubscribed';
      expect(current.contact[row.channel==='email'?'emailStatus':'smsStatus']).toBe(blocked);
    }
    await report(site,cookie,restrictions.job.id,[20,0,20,0,0]);
    for(const table of ['consent_confirmations','campaigns','campaign_approval_requests','recipient_steps'])expect(await site.count(table),table).toBe(0);
    expect(edge.sends).toEqual([]);expect(edge.sms.sends).toEqual([]);expect(edge.relaySends).toEqual([]);expect(edge.unexpected).toEqual([]);
    expect((await site.control('/_golive/emissions')).filter((entry:any)=>entry.command.kind==='campaign.dispatch')).toEqual([]);
    // The actual operator download serves the same report without creating authority.
    await page.setViewportSize({width:1440,height:1000});
    await page.context().clearCookies();
    await page.context().addCookies([{name:cookie.split('=')[0],value:cookie.split('=')[1],url:site.runtime.url}]);
    await openPage(page,site.runtime.url+'/app/audience/import');
    const downloadLink=page.locator(`a[href="/api/audience/imports/${update.job.id}/report"]`);
    await expect(downloadLink).toBeVisible();
    const beforeDownload=await saved(site);
    const downloaded=page.waitForEvent('download');await downloadLink.click();
    const download=await downloaded;expect(download.suggestedFilename()).toBe('import-reconciliation.md');
    expect(await readFile((await download.path())!,'utf8')).toBe(reconciliation);
    expect(await saved(site)).toEqual(beforeDownload);
    await page.screenshot({path:info.outputPath('csv-report-1440.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});
    await page.screenshot({path:info.outputPath('csv-report-390.png'),fullPage:true});
    await page.setViewportSize({width:1440,height:1000});
    await record('csv-rules-reconciliation.md',reconciliation);
    await record('csv-rules-probe.json',{canonicalId:original.contact.id,updateCounts:update.preview.counts,rerunJob:retried.job.id,undo:undone.job.state,consentCounts:consent.preview.counts,restrictions:outcomes,restrictionUndo:'undone',handoffs:0});
    await mailchimpFilesJourney(site,cookie);
    await restrictionSignals(site,cookie);
    await kitFilesJourney(site,cookie);
  } finally {await site.runtime.close();await edge.close();}
}
