import { readFile } from 'node:fs/promises';
import { test, expect } from '@playwright/test';
import { installation, record, tableCounts } from './support';
import { providerEdge } from '../go-live/edge';
import { eventSigner } from '../go-live/sendgrid-events';
import { draftCampaign, json, sender } from '../go-live/harness';
import { openPage } from '../support/navigation';
import { parseCsv } from '../../src/core/features/audience/csv';
import { moveKlaviyo } from '../../scripts/move-klaviyo.mjs';

test('[MOVE-002][CONT-024] Klaviyo profile and suppression downloads move without sending or replay writes', async ({page,browser}) => {
  const edge=await providerEdge();
  const site=await installation(edge,eventSigner());
  try {
    const file=async (name:string)=>({name,csv:await readFile(new URL('./fixtures/klaviyo/'+name,import.meta.url),'utf8')});
    const [profiles,suppressions,campaigns]=await Promise.all(['profiles.csv','suppressions.csv','campaign-analytics.csv'].map(file));
    const origin=site.runtime.url, cookie=await site.open();
    await json(await site.call('/api/settings/sender',{method:'PUT',cookie,body:{...sender,displayName:'Rivière Studio'}}),200);
    await site.control('/_golive/sender-evidence');
    const consent={brandOrLegalSender:'Rivière Studio',messageCategory:'newsletter',frequencyDisclosure:'Monthly',
      destinationJurisdiction:'US CA',consentText:'Send me the Rivière Studio letter each month.',consentVersion:'riviere-2026'};
    const attestations=[{nonce:crypto.randomUUID(),sourceKey:'klaviyo-profiles:profiles.csv',typedSource:'Klaviyo profiles — profiles.csv',
      answers:{brand:'yes',category:'yes',frequency:'yes',jurisdiction:'yes',wording:'yes',notPurchased:'yes'}}];
    const args={origin,cookie,profiles,suppressions,campaigns,evidence:{consent,attestations}};
    const before=await tableCounts(site), sends=edge.sends.length;
    const nativeProfiles={...profiles,preset:'klaviyo-profiles'};
    const previewPath='/api/audience/import-preview';
    const alone=await json(await site.call(previewPath,{method:'POST',cookie,body:{files:[nativeProfiles],consent,attestations}}),400);
    expect(alone.detail).toContain('full global suppressions CSV');
    const shortProfile={...nativeProfiles,csv:'Email,Email Marketing Consent\r\nduplicate@example.com,Never Subscribed\r\n,\r\n'};
    const emptySuppression={...suppressions,preset:'klaviyo-suppressions',csv:'Email,Suppression Reason,Suppression Timestamp\r\n'};
    const empty=await json(await site.call(previewPath,{method:'POST',cookie,body:{files:[shortProfile,emptySuppression]}}),200);
    expect(empty.counts).toMatchObject({input:2,rejected:1});
    const invalid={...emptySuppression,csv:emptySuppression.csv+'invalid,Hard Bounced,2026-10-15T10:03:00+05:30\r\n'};
    const blocked=await json(await site.call(previewPath,{method:'POST',cookie,body:{files:[shortProfile,invalid],consent,attestations}}),200);
    expect(blocked.rows.find((row:{file:string})=>row.file===invalid.name).outcome).toBe('rejected');
    expect((await site.call('/api/audience/imports',{method:'POST',cookie,body:{fingerprint:blocked.fingerprint}})).status).toBe(409);

    const dry=await moveKlaviyo(args);
    expect(dry.mode).toBe('preview');
    expect(dry.counts).toEqual([
      {file:'profiles.csv',in:1202,carried:1200,reportedNotCarried:2},
      {file:'suppressions.csv',in:21,carried:21,reportedNotCarried:0},
      {file:'campaign-analytics.csv',in:3,carried:0,reportedNotCarried:3},
    ]);
    expect(dry.references).toEqual({in:2,carried:0,reportedNotCarried:2});
    expect(dry.exceptions).toEqual(expect.arrayContaining([
      expect.objectContaining({file:'profiles.csv',row:1202,outcome:'skipped',reasons:[expect.stringContaining('Duplicate destination')]}),
      expect.objectContaining({file:'profiles.csv',row:1203,outcome:'rejected'}),
      expect.objectContaining({file:'profiles.csv',row:7,reasons:['klaviyo-email-consent-timestamp-missing']}),
      expect.objectContaining({file:'profiles.csv',row:8,reasons:['invalid-klaviyo-email-consent-timestamp']}),
    ]));
    expect(await site.count('contacts')).toBe(before.contacts);
    const applied=await moveKlaviyo({...args,apply:true});
    expect(applied.mode).toBe('completed');
    expect(applied.counts).toEqual(dry.counts);
    const report=await site.call(applied.reportPath!,{cookie});
    expect(report.status).toBe(200);
    const text=await report.text();
    expect(text).toContain('combined-suppression');
    expect(text).toContain('Duplicate destination');
    expect(await site.count('contacts')).toBe(1201);
    const statuses=await site.rows('SELECT email_status status,count(*) n FROM contacts GROUP BY email_status ORDER BY email_status');
    expect(Object.fromEntries(statuses.map(({status,n})=>[status,n]))).toEqual({
      'non-subscribed':123,subscribed:938,suppressed:21,unsubscribed:119,
    });
    expect(await site.count('consent_confirmations')).toBe(before.consent_confirmations);
    expect(await site.count('sms_service_messages')).toBe(before.sms_service_messages);
    expect(await site.count('recipient_steps')).toBe(before.recipient_steps);
    expect(await site.count('campaigns')).toBe(before.campaigns);
    expect(edge.sends).toHaveLength(sends);

    await page.context().addCookies([{name:cookie.split('=')[0],value:cookie.split('=')[1],url:origin}]);
    const publicContext=await browser.newContext();
    try {
      const publicPage=await publicContext.newPage();
      await openPage(publicPage,origin+'/subscribe');
      const sample=parseCsv(profiles.csv,{sourceColumns:true}).slice(0,5);
      const sampleIds:string[]=[];
      for (const [index, source] of sample.entries()) {
        const status=['subscribed','suppressed','non-subscribed','unsubscribed','subscribed'][index];
        const sms=index===3?'unsubscribed':'non-subscribed';
        const [contact]=await site.rows(`SELECT id FROM contacts WHERE email='${source.Email}'`);
        sampleIds.push(contact.id);
        const endpoint='/api/contacts/'+contact.id;
        const view=await json(await site.call(endpoint,{cookie}),200);
        expect(view.contact).toMatchObject({email:source.Email,displayName:source['First Name']+' '+source['Last Name'],emailStatus:status,smsStatus:sms});
        expect(view.profile.properties).toMatchObject(source);
        expect(view.phones[0]).toMatchObject({phoneE164:source['Phone Number'],channelStatus:sms});
        expect(view.consent.map((row:{captureMethod:string;occurredAt:string})=>[row.captureMethod,row.occurredAt])).toEqual(
          status==='subscribed'?[['incumbent-held',new Date(source['Email Marketing Consent Timestamp']).toISOString()]]:[],
        );
        if(index===1) expect(view.timeline).toContainEqual(expect.objectContaining({kind:'klaviyo-suppression',detail:expect.stringContaining('Hard Bounced'),occurredAt:'2026-10-15T04:33:00.000Z'}));
        await openPage(page,origin+'/app/audience/'+contact.id);
        await expect(page.getByRole('heading',{name:view.contact.displayName,exact:true})).toBeVisible();
        await expect(page.getByRole('region',{name:'Contact properties'})).toContainText(source['Preferred language']);
        if(index===0) {
          const link=source['Membership card URL'];
          await expect(page.getByRole('region',{name:'Contact properties'})).toContainText(link);
          await expect(page.locator(`a[href="${link}"]`)).toHaveCount(0);
        }
        const denied=await publicContext.request.get(origin+endpoint,{maxRedirects:0});
        expect(denied.status()).toBe(401);
        await expect(publicPage.locator('body')).not.toContainText(view.contact.displayName);
      }
      const after=await tableCounts(site);
      const contacts=await site.rows('SELECT id,updated_at,email_status,sms_status FROM contacts ORDER BY id');
      const replay=await moveKlaviyo({...args,apply:true});
      expect(replay).toMatchObject({jobId:applied.jobId,mode:'completed',continuations:0});
      expect(await tableCounts(site)).toEqual(after);
      expect(await site.rows('SELECT id,updated_at,email_status,sms_status FROM contacts ORDER BY id')).toEqual(contacts);
      expect(edge.sends).toHaveLength(sends);
      const draft=await draftCampaign(site,cookie,'Rivière review only',sample.map(row=>row.Email),new Date(Date.now()+3600_000));
      const review=await json(await site.call('/api/campaigns/'+draft.campaignId+'/checks',{method:'POST',cookie,body:{revisionId:draft.revisionId}}),200);
      expect(review.eligibleCount).toBe(2);
      expect(review.incumbentHeldCount).toBe(2);
      expect(edge.sends).toHaveLength(sends);
      const timings={dryRunMs:dry.previewMs,appliedPreviewMs:applied.previewMs,applyMs:applied.applyMs,
        continuations:applied.continuations,replayPreviewMs:replay.previewMs,replayApplyMs:replay.applyMs};
      console.log('Klaviyo move-in',JSON.stringify({counts:applied.counts,statuses,timings}));
      await record('klaviyo-receipt.json',{...applied,statuses,timings,sampleIds});
    } finally { await publicContext.close(); }
  } finally { await site.runtime.close(); await edge.close(); }
});
