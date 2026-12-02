import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test } from '@playwright/test';
import { moveKlaviyo } from '../../scripts/move-klaviyo.mjs';
import { providerEdge } from '../go-live/edge';
import { eventSigner } from '../go-live/sendgrid-events';
import { availableTransport, confirmedContact, json, sender } from '../go-live/harness';
import { installation, consentEvidence } from './support';

test('[MOVE-002] native Klaviyo fields bind consent to the exported destination and retain custom data', async () => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    const evidence = {consent: consentEvidence, attestations: [{
      nonce: crypto.randomUUID(), sourceKey: 'klaviyo-profiles:profiles.csv', typedSource: 'Klaviyo profiles — profiles.csv',
      answers: {brand:'yes',category:'yes',frequency:'yes',jurisdiction:'yes',wording:'yes',notPurchased:'yes'},
    }]};
    const suppressions = {name:'suppressions.csv', csv:'Email,Reason,Timestamp\r\n'};
    const profiles = {name:'profiles.csv', csv:[
      'Email,Phone Number,Phone,Email Marketing Consent,Email_Marketing_Consent,Email Marketing Consent Timestamp,SMS Marketing Consent,source_tags_json',
      'reader@example.test,+12025550101,+12025550199,Unsubscribed,Subscribed,2024-02-28 12:05:00,Unsubscribed,',
      'optout@example.test,unknown,unknown,Unsubscribed,Unsubscribed,,Never Subscribed,',
      'date@example.test,,,Subscribed,Subscribed,2024-02-31 12:00:00,Never Subscribed,',
      'custom@example.test,,,Never Subscribed,Never Subscribed,,Never Subscribed,handwritten',
      'no-phone@example.test,,,Never Subscribed,Never Subscribed,,Unsubscribed,',
      'missing-at,+12025550102,+12025550102,Never Subscribed,Never Subscribed,,Unsubscribed,',
    ].map((line,index) => line + (index===0 ? ',importedTopics' : ',botany')).join('\r\n')};
    const args = {origin:site.runtime.url, cookie, profiles, suppressions, evidence, apply:true};
    const receipt = await moveKlaviyo(args);
    expect(receipt.mode).toBe('completed');
    const contacts = await site.rows('SELECT email,email_status,sms_status FROM contacts ORDER BY email');
    const contact = (email:string) => contacts.find(row => row.email === email+'@example.test');
    expect.soft(contact('reader')?.email_status, 'Klaviyo email opt-out').toBe('unsubscribed');
    expect.soft(await site.rows('SELECT phone_e164,channel_status FROM contact_phones ORDER BY phone_e164'), 'Klaviyo SMS opt-out destination').toEqual([
      {phone_e164:'+12025550101',channel_status:'unsubscribed'},
      {phone_e164:'+12025550102',channel_status:'unsubscribed'},
    ]);
    expect.soft(contact('optout')?.email_status, 'valid opt-out alongside an unusable phone').toBe('unsubscribed');
    expect.soft(contact('date')?.email_status, 'nonexistent consent date').toBe('non-subscribed');
    expect.soft(contact('custom')?.email_status, 'opaque custom profile value').toBe('non-subscribed');
    expect.soft(receipt.exceptions, 'unapplied SMS restriction').toContainEqual(expect.objectContaining({
      file:profiles.name,row:6,reasons:expect.arrayContaining([expect.stringMatching(/phone/i)]),
    }));
    const [reader] = await site.rows("SELECT id FROM contacts WHERE email='reader@example.test'");
    const view = await json(await site.call('/api/contacts/'+reader.id,{cookie}),200);
    expect.soft(view.profile.properties).toMatchObject({
      'importedTopics':'botany','Email_Marketing_Consent':'Subscribed','Phone':'+12025550199','Phone Number':'+12025550101',
    });
    expect(edge.sends).toHaveLength(0);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});

test('[MOVE-002] a header-only profiles export still imports suppression-only addresses', async () => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    await moveKlaviyo({origin:site.runtime.url,cookie,evidence:{},apply:true,
      profiles:{name:'earlier.csv',csv:'Email,Email Marketing Consent,Reason\nprior@example.test,Never Subscribed,Workshop'},
      suppressions:{name:'empty.csv',csv:'Email\n'},
    });
    const args = {origin:site.runtime.url, cookie, evidence:{},
      profiles:{name:'profiles.csv',csv:'Email,Email Marketing Consent\r\n'},
      suppressions:{name:'suppressions.csv',csv:'Email,Reason\r\nremoved@example.test,Hard Bounced\r\nprior@example.test,Marked as Spam\r\n'}, apply:true};
    const receipt = JSON.parse((await command(args)).stdout);
    expect(receipt.counts).toEqual([
      {file:'profiles.csv',in:0,carried:0,reportedNotCarried:0},
      {file:'suppressions.csv',in:2,carried:2,reportedNotCarried:0},
    ]);
    const contacts = await site.rows('SELECT id,email,email_status FROM contacts ORDER BY email');
    expect(contacts).toMatchObject([{email:'prior@example.test',email_status:'suppressed'},{email:'removed@example.test',email_status:'suppressed'}]);
    const view = await json(await site.call('/api/contacts/'+contacts[0].id,{cookie}),200);
    expect(view.timeline).toContainEqual(expect.objectContaining({kind:'klaviyo-suppression',detail:expect.stringContaining('Marked as Spam')}));
    expect(view.profile.properties.Reason).toBe('Workshop');
    expect((await moveKlaviyo(args)).jobId).toBe(receipt.jobId);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});

async function command(args:{origin:string;cookie:string;profiles:{name:string;csv:string};suppressions:{name:string;csv:string};evidence:object;apply?:boolean}) {
  const dir = await mkdtemp(join(tmpdir(), 'mango-cli-'));
  try {
    for (const [name,value] of [
      ['connection.json',JSON.stringify({origin:args.origin,cookie:args.cookie})],['evidence.json',JSON.stringify(args.evidence)],
      [args.profiles.name,args.profiles.csv],[args.suppressions.name,args.suppressions.csv],
    ]) await writeFile(join(dir,name),value,{mode:0o600});
    return await promisify(execFile)(process.execPath,[
      'scripts/move-klaviyo.mjs','--connection',join(dir,'connection.json'),'--evidence',join(dir,'evidence.json'),
      '--profiles',join(dir,args.profiles.name),'--suppressions',join(dir,args.suppressions.name),...(args.apply?['--apply']:[]),
    ]);
  } finally { await rm(dir,{recursive:true,force:true}); }
}

test('[BASE-SECRET-001] CLI diagnostics keep malformed session input private', async () => {
  const marker = 'private-fixture-marker';
  const result = await command({origin:'http://127.0.0.1',cookie:marker+'\ninvalid',evidence:{},
    profiles:{name:'profiles.csv',csv:'Email,Email Marketing Consent\nreader@example.test,Unsubscribed'},
    suppressions:{name:'suppressions.csv',csv:'Email\n'},
  }).then(() => ({code:0,disclosed:false}), error => ({
    code:error.code, disclosed:(error.stderr+error.stdout).includes(marker),
  }));
  expect(result).toEqual({code:1,disclosed:false});
});

test('[MOVE-002] a refused apply reconciles to zero writes', async () => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const receipt = await moveKlaviyo({origin:site.runtime.url, cookie:await site.open(), evidence:{}, apply:true,
      profiles:{name:'profiles.csv',csv:'Email,Email Marketing Consent\nreader@example.test,Unsubscribed'},
      suppressions:{name:'suppressions.csv',csv:'Email\nundeliverable'},
    });
    expect(receipt.mode).toBe('blocked');
    expect(await site.count('contacts')).toBe(0);
    expect(receipt.counts.every(file => file.carried===0 && file.reportedNotCarried===file.in)).toBe(true);
    expect(receipt.exceptions).toContainEqual(expect.objectContaining({file:'profiles.csv',row:2,reasons:expect.any(Array)}));
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});

test('[MOVE-002] retrying a completed import respects consent confirmed after the import', async () => {
  const edge = await providerEdge();
  const site = await installation(edge,eventSigner());
  try {
    const cookie = await site.open(), email = 'returning@example.test';
    await json(await site.call('/api/settings/sender',{method:'PUT',cookie,body:sender}),200);
    await site.control('/_golive/sender-evidence');
    const preview = await json(await site.call('/api/audience/import-preview',{method:'POST',cookie,body:{
      files:[{name:'prior.csv',preset:'csv-non-subscribed',csv:'Email\n'+email}],
    }}),200);
    await json(await site.call('/api/audience/imports',{method:'POST',cookie,body:{fingerprint:preview.fingerprint}}),200);
    await confirmedContact(site,edge,cookie,email,'Returning reader');
    const args = {origin:site.runtime.url,cookie,evidence:{},apply:true,
      profiles:{name:'profiles.csv',csv:'Email,Email Marketing Consent\n'+email+',Unsubscribed\nnew@example.test,Never Subscribed'},
      suppressions:{name:'suppressions.csv',csv:'Email\n'},
    };
    const read = () => site.rows("SELECT email_status,channel_status FROM contacts JOIN contact_email_addresses ON contact_id=contacts.id WHERE contacts.email='returning@example.test'");
    const applied = await moveKlaviyo(args);
    expect(await read()).toEqual([{email_status:'unsubscribed',channel_status:'unsubscribed'}]);
    await availableTransport(site);
    const {disclosure} = await json(await site.call('/subscribe/info'),200);
    const sentBefore = edge.sends.length;
    await json(await site.call('/subscribe',{method:'POST',headers:{'CF-Connecting-IP':'198.51.100.18'},body:{email,consent:true,disclosure}}),202);
    expect(edge.sends.length).toBe(sentBefore+1);
    const text = edge.sends.at(-1)!.body.content.find((part:{type:string})=>part.type==='text/plain').value;
    const link = text.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0];
    expect((await fetch(site.local(link),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'})).status).toBe(200);
    const confirmed = await read();
    expect(confirmed).toEqual([{email_status:'subscribed',channel_status:'subscribed'}]);
    await confirmedContact(site,edge,cookie,'new@example.test','New reader');
    const sends = edge.sends.length;
    const replay = await moveKlaviyo(args);
    expect(replay.jobId).toBe(applied.jobId);
    expect(await read()).toEqual(confirmed);
    expect(edge.sends).toHaveLength(sends);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
