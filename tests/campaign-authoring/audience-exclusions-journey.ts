import {expect,type Page,type Response,type TestInfo} from '@playwright/test';
import {draftAudienceJourney} from './draft-audience-journey';
import {authoringRuntime} from './browser-runtime.mjs';
import {localSessionCookieName} from '../support/local-session';
import {openPage,reloadPage} from '../support/navigation';
import {saveFullDraft} from '../support/save-full-draft';
import {emailByteLimit} from '../../src/core/features/campaigns/email-size';

/** Native contacts and recorded orders drive the operator's live draft counts. */
export async function audienceExclusionsJourney(page:Page,info:TestInfo) {
  const runtime=await authoringRuntime({suite:'audience-exclusions'});
  try {
    await page.context().setExtraHTTPHeaders({});
    const control=async(path:string)=>{
      const response=await page.request.get(runtime.url+path,{headers:{'X-Test-Token':runtime.token}});
      expect(response.status(),await response.text()).toBe(200);
      return response.json();
    };
    const session=await control('/_authoring/open');
    await control('/_authoring/exclusion-contacts');
    const headers={Cookie:`${localSessionCookieName(runtime.url)}=${session.token}`,Origin:runtime.url};
    const inclusion={version:1,operator:'all',predicates:[{sourceType:'contact',field:'displayName',comparator:'contains',value:'synthetic-mango-20'}]};
    const created=await page.request.post(runtime.url+'/api/campaigns',{headers,data:{}});
    expect(created.status(),await created.text()).toBe(201);
    const {campaignId,revisionId}=await created.json();
    const saved=await page.request.patch(`${runtime.url}/api/campaign-revisions/${revisionId}`,{headers,data:{
      name:'synthetic-mango-206',emailSubject:'Synthetic audience proof',emailBody:'<p>Garden news</p>',
      inclusionRuleJson:JSON.stringify(inclusion),exclusionRulesJson:'[]',
      steps:[0,1].map(n=>({channel:'email',timezone:'UTC',scheduledAt:`2031-11-04T${10+n}:00:00.000Z`,sendByAt:`2031-11-04T${12+n}:00:00.000Z`,whyThisTime:'Operator selected time'})),
    }});
    expect(saved.status(),await saved.text()).toBe(200);
    const read=async()=>{
      const response=await page.request.get(`${runtime.url}/api/campaigns/${campaignId}`,{headers});
      expect(response.status()).toBe(200);return response.json();
    };
    const contacts=await page.request.get(runtime.url+'/api/audience',{headers});
    expect(contacts.status()).toBe(200);
    expect((await contacts.json()).contacts.filter((row:any)=>row.displayName.startsWith('synthetic-mango-20')).map((row:any)=>[row.displayName,row.emailStatus]).sort()).toEqual([
      ['synthetic-mango-201','subscribed'],['synthetic-mango-202','subscribed'],['synthetic-mango-203','subscribed'],['synthetic-mango-204','unsubscribed'],
    ]);
    await page.context().addCookies([{name:localSessionCookieName(runtime.url),value:session.token,url:runtime.url}]);
    await page.setViewportSize({width:1440,height:1000});
    const estimate=page.getByLabel('Live audience estimate',{exact:true});
    const field=(name:string)=>page.getByLabel(name,{exact:true});
    const audienceResponse=(exclusions:unknown[],include=inclusion)=>page.waitForResponse(response=>{
      if(response.url()!==runtime.url+'/api/campaign-authoring/audience'||response.request().method()!=='POST')return false;
      const body=response.request().postDataJSON();
      return body.inclusionRuleJson===JSON.stringify(include)&&body.exclusionRulesJson===JSON.stringify(exclusions);
    });
    const counts=async(response:Response,eligible:number,excluded:number,candidates=4)=>{
      expect(response.status()).toBe(200);
      const request=response.request().postDataJSON();
      expect(request.channels).toEqual(['email']);expect(request.stepCounts).toEqual({email:2,sms:0});
      const result=await response.json();
      expect(result).toMatchObject({status:'ok',candidateCount:candidates,eligibleCount:eligible,excludedCount:excluded,
        channelCounts:[{channel:'email',stepCount:2,eligibleContactCount:eligible,recipientStepCount:eligible*2}]});
      await expect(estimate).toContainText(`${candidates} candidate${candidates===1?'':'s'} · ${eligible} eligible contact${eligible===1?'':'s'} · ${excluded} excluded contact${excluded===1?'':'s'}`);
      await expect(estimate).toContainText(`Email: ${eligible} eligible contact${eligible===1?'':'s'} · ${eligible*2} message${eligible*2===1?'':'s'} across 2 steps`);
      console.log(`PROBE CAMP-020 counts: candidates=${candidates} eligible=${eligible} excluded=${excluded} emailSteps=${eligible*2}`);
      return result;
    };
    const noAuthority=async()=>{
      expect(await control('/_authoring/state')).toEqual({jobs:[],recipients:[],approvals:[]});
      const detail=await read();expect(detail.campaign.state).toBe('draft');expect(detail.revision.state).toBe('draft');expect(detail.revision.approvedAt).toBeNull();
    };
    const saveAndReopen=async(exclusions:Array<{predicate:{sourceType:string;field:string;comparator:string;value:string}}>,eligible:number,excluded:number)=>{
      await page.getByRole('button',{name:'Save full draft',exact:true}).click();
      await expect(page.getByRole('status').filter({hasText:'Draft saved.'})).toBeVisible();
      const detail=await read();
      expect(JSON.parse(detail.revision.inclusionRuleJson)).toEqual(inclusion);
      expect(JSON.parse(detail.revision.exclusionRulesJson)).toEqual(exclusions);
      const response=audienceResponse(exclusions);await reloadPage(page);await counts(await response,eligible,excluded);
      for(const [index,{predicate}]of exclusions.entries()) {
        await expect(field(`Exclude ${index+1} field`)).toHaveValue(`${predicate.sourceType}:${predicate.field}`);
        await expect(field(`Exclude ${index+1} comparison`)).toHaveValue(predicate.comparator);
        await expect(field(`Exclude ${index+1} value`)).toHaveValue(predicate.value);
      }
      await noAuthority();
    };
    let response=audienceResponse([]);
    await openPage(page,`${runtime.url}/app/campaigns/${campaignId}/review`);await counts(await response,3,1);
    // Inclusion edits still reach the native selection door with independent totals.
    const narrow={...inclusion,predicates:[{...inclusion.predicates[0],value:'synthetic-mango-201'}]};
    response=audienceResponse([],narrow);await field('Include 1 value').fill('synthetic-mango-201');await counts(await response,1,0,1);
    response=audienceResponse([]);await field('Include 1 value').fill('synthetic-mango-20');await counts(await response,3,1);
    await page.getByRole('button',{name:'Add exclusion',exact:true}).click();
    await field('Exclude 1 field').selectOption('contact:displayName');
    const exclusion={version:1,reason:'operator-exclusion-1',predicate:{sourceType:'contact',field:'displayName',comparator:'contains',value:'synthetic-mango-201'}};
    response=audienceResponse([exclusion]);await field('Exclude 1 value').fill('synthetic-mango-201');
    expect((await counts(await response,2,2)).exclusions).toContainEqual({reason:exclusion.reason,count:1});
    await noAuthority();await saveAndReopen([exclusion],2,2);
    const changed={...exclusion,predicate:{...exclusion.predicate,comparator:'neq'}};
    response=audienceResponse([changed]);await field('Exclude 1 comparison').selectOption('neq');
    expect((await counts(await response,1,3)).exclusions).toContainEqual({reason:exclusion.reason,count:3});
    await noAuthority();await saveAndReopen([changed],1,3);
    // Capture this same changed screen once at each required proof width.
    for(const width of [1440,390]) {
      await page.setViewportSize({width,height:1000});
      await page.getByRole('group',{name:'Who should receive this?',exact:true}).screenshot({path:info.outputPath(`audience-exclusions-${width}.png`)});
    }
    await page.setViewportSize({width:1440,height:1000});
    response=audienceResponse([]);await page.getByRole('button',{name:'Remove exclusion 1',exact:true}).click();await counts(await response,3,1);
    await saveAndReopen([],3,1);await expect(field('Exclude 1 field')).toHaveCount(0);
    // Hold an actual old native response until a newer rule has rendered.
    let held!:()=>void,release!:()=>void,finished!:()=>void;
    const requested=new Promise<void>(resolve=>{held=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;}),delivered=new Promise<void>(resolve=>{finished=resolve;});
    await page.route(runtime.url+'/api/campaign-authoring/audience',async route=>{
      const result=await route.fetch();held();await gate;await route.fulfill({response:result});finished();
    },{times:1});
    await field('Include 1 value').fill('synthetic-mango-201');await requested;
    response=audienceResponse([]);await field('Include 1 value').fill('synthetic-mango-20');await counts(await response,3,1);
    const oldResponse=audienceResponse([],narrow);release();await delivered;expect((await (await oldResponse).json()).eligibleCount).toBe(1);
    await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
    await expect(estimate).toContainText('4 candidates · 3 eligible contacts · 1 excluded contact');
    // A real recorded order changes an exclusion; missing and stale sources cannot show plausible counts.
    await page.getByRole('button',{name:'Add exclusion',exact:true}).click();
    await field('Exclude 1 field').selectOption('order:total');await field('Exclude 1 comparison').selectOption('gt');
    const orderExclusion={version:1,reason:'operator-exclusion-1',predicate:{sourceType:'order',field:'total',comparator:'gt',value:90}};
    response=audienceResponse([orderExclusion]);await field('Exclude 1 value').fill('90');
    const missing=await (await response).json();expect(missing).toMatchObject({status:'unavailable',candidateCount:null,eligibleCount:null,excludedCount:null,channelCounts:null});
    await expect(estimate).toContainText('Counts unavailable.');
    await control('/_authoring/exclusion-source');
    // Editing the threshold requests the now-current evidence without replacing it with a fake response.
    const current={...orderExclusion,predicate:{...orderExclusion.predicate,value:95}};
    response=audienceResponse([current]);await field('Exclude 1 value').fill('95');await counts(await response,2,2);

    // Only the reader with the recorded 100 order can supply a name. Moving
    // the exclusion across that amount must change both personalized parts.
    await page.setViewportSize({width:390,height:844});
    await field('Include 1 value').fill('synthetic-mango-201');
    await page.getByRole('button',{name:'HTML mode',exact:true}).click();
    const greeting='<p>Hello {{displayName | fallback: friend}}</p>';
    const meter=page.getByRole('status',{name:'Email sent size'});
    const measure=async(threshold:number,edit:()=>Promise<void>)=>{
      const result=page.waitForResponse(response=>{
        if(response.url()!==runtime.url+'/api/campaign-authoring/email-size'||response.request().method()!=='POST')return false;
        const draft=response.request().postDataJSON();
        return draft.emailBody.includes(greeting)&&draft.inclusionRuleJson===JSON.stringify(narrow)
          &&JSON.parse(draft.exclusionRulesJson)[0]?.predicate.value===threshold;
      });
      await edit();
      const reply=await result;
      expect(reply.status()).toBe(200);
      const {htmlBytes,textBytes}=await reply.json();
      await expect(meter).toContainText(String(htmlBytes));
      await expect(meter).toContainText(String(textBytes));
      return {htmlBytes,textBytes};
    };
    const fallback=await measure(95,()=>field('Email body').fill(greeting));
    const selected=await measure(105,()=>field('Exclude 1 value').fill('105'));
    const growth=Buffer.byteLength('synthetic-mango-201')-Buffer.byteLength('friend');
    expect(selected).toEqual({htmlBytes:fallback.htmlBytes+growth,textBytes:fallback.textBytes+growth});
    await saveFullDraft(page,revisionId);
    const stored=(await read()).revision;
    expect(stored.emailBody).toContain(greeting);
    expect(JSON.parse(stored.inclusionRuleJson)).toEqual(narrow);
    expect(JSON.parse(stored.exclusionRulesJson)).toEqual([{...current,predicate:{...current.predicate,value:105}}]);
    await reloadPage(page);
    await expect(meter).toContainText(String(selected.htmlBytes));
    await expect(meter).toContainText(String(selected.textBytes));
    expect((await read()).revision).toEqual(stored);
    await field('Include 1 value').fill('synthetic-mango-20');
    await page.setViewportSize({width:1440,height:1000});

    await control('/_authoring/exclusion-source-stale');
    response=audienceResponse([orderExclusion]);await field('Exclude 1 value').fill('90');
    expect(await (await response).json()).toMatchObject({status:'stale',candidateCount:null,eligibleCount:null,excludedCount:null,channelCounts:null});
    await expect(estimate).toContainText('Counts unavailable.');await noAuthority();
    // A stale order cannot prove that the only possible reader is excluded.
    expect(await measure(90,()=>field('Include 1 value').fill('synthetic-mango-201'))).toEqual(selected);
    expect((await read()).revision).toEqual(stored);

    // A current order rules this reader out. If the order goes stale, Save
    // must allow for the name again, even with no keystroke in the editor.
    await page.setViewportSize({width:390,height:844});
    await control('/_authoring/exclusion-source');
    await page.getByRole('button',{name:'HTML mode',exact:true}).click();
    const padding=emailByteLimit-fallback.htmlBytes-Buffer.byteLength('<p>.</p>');
    const letter=(length:number)=>greeting+'<p>'+''.padEnd(length,'Garden tasks. ')+'.</p>';
    const fitting=await measure(90,()=>field('Email body').fill(letter(padding)));
    expect(fitting.htmlBytes).toBe(emailByteLimit);
    await saveFullDraft(page,revisionId);
    const original=(await read()).revision;
    const refresh=async(name:string)=>{
      const [response]=await Promise.all([
        page.waitForResponse(r=>r.url()===runtime.url+'/api/campaigns/'+campaignId+'/checks'&&r.request().method()==='POST'),
        page.getByRole('button',{name,exact:true}).click(),
      ]);
      expect(response.status()).toBe(200);
      const saved=await read();
      const size=saved.checks.find((check:any)=>check.kind==='message.email-size');
      expect((await response.json()).checks).toContainEqual(expect.objectContaining({kind:size.kind,detail:size.detail,blocking:size.blocking}));
      return size;
    };
    await control('/_authoring/exclusion-source-stale');
    const over=await refresh('Refresh audience and checks');
    expect(over.blocking).toBe(true);
    expect(over.detail).toContain(`${fitting.htmlBytes+growth} bytes`);
    expect(over.detail).toContain(`${fitting.textBytes+growth} bytes`);
    await expect(estimate).toContainText('Counts unavailable.');
    await expect(meter).toContainText(`${fitting.htmlBytes+growth} bytes`);
    await expect(meter).toContainText(`${fitting.textBytes+growth} bytes`);
    await expect(page.getByRole('button',{name:'Approve & schedule',exact:true})).toBeDisabled();
    const expectRefusal=async(extra:number)=>{
      const [refusal]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='PATCH'&&r.url()===runtime.url+'/api/campaign-revisions/'+revisionId+'?review=true'),
        page.getByRole('button',{name:'Save full draft',exact:true}).click(),
      ]);
      expect(refusal.status()).toBe(400);
      expect(await refusal.json()).toMatchObject({error:'email_too_large',size:{
        htmlBytes:fitting.htmlBytes+extra,textBytes:fitting.textBytes+extra,limitBytes:emailByteLimit,
      }});
      expect((await read()).revision).toEqual(original);
      await expect(field('Email body')).toHaveValue(letter(padding-growth+extra));
    };
    await expectRefusal(growth);
    // Even one extra byte must be refused without losing the editor or the saved copy.
    await field('Email body').fill(letter(padding-growth+1));
    await expect(meter).toContainText(`${emailByteLimit+1} bytes`);
    await expect(page.getByRole('alert').filter({hasText:`${fitting.htmlBytes+growth} bytes`})).toHaveCount(0);
    await expectRefusal(1);
    await expect(meter).toContainText(`${emailByteLimit+1} bytes`);
    await meter.screenshot({path:info.outputPath('draft-size-over-390.png')});
    await field('Email body').fill(letter(padding-growth));
    await expect(meter).toContainText(`${fitting.htmlBytes} bytes`);
    await expect(meter).toContainText(`${fitting.textBytes} bytes`);
    await expect(page.getByRole('alert').filter({hasText:`${fitting.htmlBytes+growth} bytes`})).toHaveCount(0);
    await expect(page.getByRole('alert').filter({hasText:`${emailByteLimit+1} bytes`})).toHaveCount(0);
    await saveFullDraft(page,revisionId);
    const corrected=(await read()).revision;
    await reloadPage(page);
    await expect(meter).toContainText(`${fitting.htmlBytes} bytes`);
    await meter.screenshot({path:info.outputPath('draft-size-saved-390.png')});
    await control('/_authoring/exclusion-source');
    const within=await refresh('Recheck sources');
    expect(within.blocking).toBe(false);
    expect(within.detail).toContain(`${fitting.htmlBytes-growth} bytes`);
    await expect(estimate).toContainText('1 candidate · 0 eligible contacts · 1 excluded contact');
    await expect(meter).toContainText(`${fitting.htmlBytes-growth} bytes`);
    await expect(meter).toContainText(`${fitting.textBytes-growth} bytes`);
    expect((await read()).revision).toEqual(corrected);

    // A matching unsubscribed contact still counts for Save, never for delivery.
    await field('Include 1 value').fill('synthetic-mango-204');
    await expect(meter).toContainText(`${fitting.textBytes} bytes`);
    await saveFullDraft(page,revisionId);
    const unsubscribed=await read();
    expect(unsubscribed.audience.eligibleCount).toBe(0);
    expect(unsubscribed.checks.find((check:any)=>check.kind==='message.email-size').detail).toContain(`${fitting.textBytes} bytes`);
    expect(unsubscribed.checks.find((check:any)=>check.kind==='message.email-size-advisory').findingIdentity).toBeTruthy();
    await noAuthority();
    await draftAudienceJourney(page,runtime.url,runtime.sql,info);
    await noAuthority();
  } finally {await runtime.close();}
}
