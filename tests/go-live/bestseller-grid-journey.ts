import {expect,type Page} from '@playwright/test';
import {id,line,order,page} from '../shopify/fixtures';
import {openPage} from '../support/navigation';
import {chosenCatalogEdge} from './chosen-catalog-edge';
import {providerEdge} from './edge';
import {approve,confirmedContact,consent,dispatch,draftCampaign,installation,json,sender} from './harness';
import {eventSigner} from './sendgrid-events';
import {smsDisclosure,smsProgramme,smsSender} from './sms-bindings';
import {confirmSmsReply} from './sms-confirm-reply';
import {syncSource} from './source-edge';

export async function bestsellerGridJourney(browser:Page) {
  const orders:unknown[]=[];
  const catalog=chosenCatalogEdge({six:true,orders});
  const edge=await providerEdge({commerce:request=>catalog.commerce(request),links:catalog.links});
  const site=await installation(edge,eventSigner(),{commerce:true,sms:true,networkHosts:['cdn.shopify.com']});
  try{
    const cookie=await site.open();
    const email='bestsellers@example.test';
    await json(await site.call('/api/settings/sender',{method:'PUT',cookie,body:sender}),200);
    await site.control('/_golive/sender-evidence');
    await confirmedContact(site,edge,cookie,email,'Garden reader');
    await browser.context().addCookies([{name:cookie.split('=')[0],value:cookie.split('=')[1],url:site.runtime.url}]);

    const initial=await site.control('/_golive/clock');
    // Run the SMS proof inside the same Brisbane daytime window as an operator.
    const day=86_400_000, hour=3_600_000;
    const clock=await site.control('/_golive/clock',{advanceMs:(2*hour-initial.now%day+day)%day,hold:true});
    await site.control('/_golive/sender-evidence');
    const phone='+61411111111', policy=smsProgramme(), disclosure=JSON.parse(smsDisclosure());
    const observedAt=new Date(clock.now).toISOString();
    await json(await site.call('/api/contacts/consent',{method:'POST',cookie,body:{
      ...consent,channel:'sms',permissionMethod:'in-person',affirmed:true,expressWrittenConsent:true,
      smsProgram:policy.programme,brandOrLegalSender:policy.brand,messageCategory:policy.category,frequencyDisclosure:policy.frequency,
      destinationJurisdiction:policy.jurisdiction,consentText:disclosure.text,consentVersion:disclosure.version,
      timeZone:'Australia/Brisbane',locationSource:'operator-entry',locationRecordedAt:observedAt,occurredAt:observedAt,
      contact:{email,phone,displayName:'Garden reader'},
    }}),201);
    await site.control('/_golive/cron');
    await expect.poll(async ()=>edge.sms.sends.length||JSON.stringify(await site.rows('SELECT state,reason FROM sms_service_messages')),{timeout:60000}).toBe(1);
    await confirmSmsReply(site,edge);
    const purchasedAt=new Date(clock.now-86_400_000).toISOString();
    const units=(lineId:number,product:number,variant:number,quantity:number)=>({...line(lineId,product,variant),quantity,currentQuantity:quantity});
    const purchase=(orderId:number,lines:ReturnType<typeof units>[])=>({...order,id:id('Order',orderId),createdAt:purchasedAt,updatedAt:purchasedAt,processedAt:purchasedAt,customer:null,
      displayFinancialStatus:'PAID',lineItems:page(lines),refunds:[],returns:page([])});
    orders.push(
      purchase(501,[units(601,160,1601,4),units(602,161,1611,2),units(603,162,1621,2),units(604,163,1631,1)]),
      purchase(502,[units(605,161,1612,3)]),
      {...purchase(503,[units(606,164,1641,100)]),cancelledAt:purchasedAt},
      {...purchase(504,[units(607,165,1651,100)]),test:true},
    );
    await syncSource(site,cookie,'product');
    await syncSource(site,cookie,'order');

    const marketing=()=>edge.sends.filter(send=>send.body.headers?.['List-Unsubscribe']);
    const prepare=async (name:string,empty:'hide'|'skip')=>{
      const now=await site.control('/_golive/clock');
      const due=new Date(now.now+60_000);
      const draft=await draftCampaign(site,cookie,name,[email],due);
      await openPage(browser,`${site.runtime.url}/app/campaigns/${draft.campaignId}/review`);
      await browser.getByRole('button',{name:'Block builder',exact:true}).click();
      await browser.getByRole('combobox',{name:'Block kind',exact:true}).selectOption('product-grid');
      await browser.getByRole('button',{name:'Add block',exact:true}).click();
      const picker=browser.getByRole('group',{name:'Connected catalog'});
      await picker.getByRole('button',{name:'Use bestsellers'}).click();
      await expect(picker.getByRole('listitem')).toHaveText([
        /synthetic-mango-161.*AUD 28.00/,/synthetic-mango-160.*AUD 24.00/,
        /synthetic-mango-162.*AUD 24.00/,/synthetic-mango-163.*AUD 24.00/,
      ]);
      if(empty==='skip')await picker.getByRole('combobox',{name:'When no products remain'}).selectOption('skip');
      const saved=browser.waitForResponse(response=>new URL(response.url()).pathname===`/api/campaign-revisions/${draft.revisionId}`&&response.request().method()==='PATCH');
      await browser.getByRole('button',{name:'Save full draft',exact:true}).click();
      expect((await saved).status()).toBe(200);
      if(empty==='skip'){
        const smsBody='The spring beds are in.';
        await json(await site.call(`/api/campaign-revisions/${draft.revisionId}`,{method:'PATCH',cookie,body:{smsBody,smsSender}}),200);
        const testSend=(channel:'email'|'sms',to:string)=>site.call(`/api/campaigns/${draft.campaignId}/test-send`,{
          method:'POST',cookie,body:{revisionId:draft.revisionId,channel,to},
        });
        const before=edge.sends.length;
        catalog.fail();
        try{
          const refused=await json(await testSend('email','owner@example.test'),409);
          expect(refused.blockers[0].detail).toContain('catalog values are unavailable');
          expect(edge.sends).toHaveLength(before);
          const sent=await json(await testSend('sms',phone),200);
          expect(sent.status).toBe('test-sent');
          expect(edge.sms.sends.at(-1)?.body.messages[0].message).toContain(smsBody);
        }finally{
          catalog.reset();
          catalog.price(1612,'28.00');
        }
      }
      await approve(site,cookie,draft);
      return async ()=>{
        const before=marketing().length;
        await site.control('/_golive/clock',{advanceMs:due.getTime()-(await site.control('/_golive/clock')).now+1});
        const rows=await dispatch(site,draft.campaignId,due);
        const {catalogSummary}=await json(await site.call(`/api/campaigns/${draft.campaignId}`,{cookie}),200);
        const parts=marketing().slice(before).map(send=>Object.fromEntries(send.body.content.map(({type,value}:{type:string;value:string})=>[type,value])));
        return {parts,rows,catalogSummary};
      };
    };

    catalog.price(1612,'28.00');
    const handoff=await prepare('Bestseller newsletter','hide');
    catalog.price(1601,'36.00');
    catalog.stock(1612,0);
    catalog.image(162,'https://myshop.com.evil.example/unlisted.png');
    catalog.unpublish(163);
    const sent=await handoff();
    expect(sent.parts).toHaveLength(1);
    for(const type of ['text/html','text/plain']){
      expect(sent.parts[0][type]).toContain('AUD 36.00');
      expect(sent.parts[0][type]).toContain('synthetic-mango-160');
      expect(sent.parts[0][type]).not.toMatch(/AUD 24\.00|AUD 28\.00|synthetic-mango-16[1-5]|unlisted\.png/);
    }
    expect(sent.catalogSummary.hidden).toEqual([
      {reason:'link-host-not-allowed',count:1},{reason:'out-of-stock',count:1},{reason:'unpublished',count:1},
    ]);

    for(const empty of ['hide','skip'] as const){
      catalog.reset();
      catalog.price(1612,'28.00');
      await site.control('/_golive/clock',{advanceMs:25*3_600_000});
      await site.control('/_golive/sender-evidence');
      const send=await prepare(`Empty bestseller grid ${empty}`,empty);
      for(const variant of [1601,1612,1621,1631])catalog.stock(variant,0);
      const result=await send();
      expect(result.catalogSummary.hidden).toEqual([{reason:'out-of-stock',count:4}]);
      if(empty==='hide'){
        expect(result.parts).toHaveLength(1);
        for(const type of ['text/html','text/plain']){
          expect(result.parts[0][type]).toContain('The spring beds are in.');
          expect(result.parts[0][type]).not.toMatch(/synthetic-mango-16[0-5]|MANGO_CATALOG_|<table|<h3>/);
        }
        expect(result.catalogSummary.emptyBlocks).toBe(1);
      }else{
        expect(result.parts).toHaveLength(0);
        expect(result.rows).toMatchObject([{transport_disposition:'skipped',skip_reason:'catalog-empty'}]);
        expect(result.catalogSummary.skipped).toEqual([{reason:'catalog-empty',count:1}]);
      }
    }
    expect(edge.unexpected).toEqual([]);
  }finally{
    try{await site.runtime.close();}finally{await edge.close();}
  }
}
