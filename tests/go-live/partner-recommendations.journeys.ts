import { expect, test, type Page } from '@playwright/test';
import { createHmac, randomBytes } from 'node:crypto';
import { openPage, hydrated } from '../support/navigation';
import { providerEdge } from './edge';
import { eventSigner } from './sendgrid-events';
import { availableTransport, installation, json, sender } from './harness';

async function submit(page: Page, email: string) {
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('checkbox', {name: /I agree to receive email newsletters/}).check();
  const response = page.waitForResponse(result => new URL(result.url()).pathname === '/subscribe' && result.request().method() === 'POST');
  await page.getByRole('button', {name:'Request confirmation'}).click();
  expect((await response).status()).toBe(202);
}

test('[PUB-003] a publisher recommends a partner and both count only the partner’s confirmed signup',async ({browser}) => {
  const edge = await providerEdge();
  const source = await installation(edge,eventSigner(),{origin:'https://garden.example.test'});
  const partner = await installation(edge,eventSigner(),{origin:'https://orchard.example.test'});
  const owners = await browser.newContext();
  const readers = await browser.newContext({extraHTTPHeaders:{'CF-Connecting-IP':'192.0.2.71'}});
  try {
    const sourceCookie = await source.open(), partnerCookie = await partner.open();
    const sourceName = 'Garden Letter', partnerName = 'Orchard Letter';
    await json(await source.call('/api/settings/sender',{method:'PUT',cookie:sourceCookie,body:{...sender,displayName:sourceName}}),200);
    await json(await partner.call('/api/settings/sender',{method:'PUT',cookie:partnerCookie,body:{...sender,displayName:partnerName}}),200);
    await json(await partner.call('/api/settings/opt-in/hosted',{method:'PUT',cookie:partnerCookie,body:{mode:'single'}}),200);

    const settings = '/api/audience/signup/partners';
    expect((await source.call(settings)).status).toBe(401);
    const [sourceCookieName, sourceCookieValue] = sourceCookie.split('=');
    const [partnerCookieName, partnerCookieValue] = partnerCookie.split('=');
    await owners.addCookies([
      {name:sourceCookieName,value:sourceCookieValue,url:source.runtime.url},
      {name:partnerCookieName,value:partnerCookieValue,url:partner.runtime.url},
    ]);
    const owner = await owners.newPage();
    await openPage(owner, source.runtime.url+'/app/audience');
    const config = owner.getByRole('form',{name:'Partner newsletter settings'});
    await config.getByLabel('Newsletter name').fill(partnerName);
    await config.getByLabel('Newsletter origin').fill(partner.runtime.url);
    await config.getByRole('button',{name:'Generate pairing code'}).click();
    const pairing = await config.getByLabel('Pairing code',{exact:true}).inputValue();
    await config.getByLabel('Offer this link after email signup').check();
    await config.getByRole('button',{name:'Save partner'}).click();
    await expect(owner.getByRole('button',{name:`Edit ${partnerName}`})).toBeVisible();
    const sourceSettings = await json(await source.call(settings,{cookie:sourceCookie}),200);
    expect(sourceSettings).toEqual({partners:[{name:partnerName,origin:partner.runtime.url,offered:true,disconnected:false}]});
    expect((await source.call(settings,{method:'PUT',cookie:sourceCookie,
      body:{name:'Unrelated newsletter',origin:'https://harbor.example.com',offered:true,pairing}})).status).toBe(409);
    await json(await partner.call(settings,{method:'PUT',cookie:partnerCookie,
      body:{name:sourceName,origin:source.runtime.url,offered:false,pairing}}),200);

    const sourceReport = () => source.call('/api/insights/list-growth',{cookie:sourceCookie}).then(response => json(response,200));
    const partnerReport = () => partner.call('/api/insights/list-growth',{cookie:partnerCookie}).then(response => json(response,200));
    const reader = await readers.newPage();
    const email = 'partner-journey-reader@example.test';
    await openPage(reader,source.runtime.url+'/subscribe');
    const recommendation = reader.getByRole('link',{name:partnerName});
    await expect(recommendation).toHaveCount(0);
    await submit(reader,email);

    const recommendationUrl = new URL((await recommendation.getAttribute('href'))!);
    expect(recommendationUrl.origin).toBe(partner.runtime.url);
    expect(recommendationUrl.pathname).toBe('/subscribe');
    expect([...recommendationUrl.searchParams.keys()]).toEqual(['recommendedBy']);
    expect(recommendationUrl.href.includes(email) || recommendationUrl.href.includes(pairing)).toBe(false);
    const opened = reader.waitForEvent('popup');
    await recommendation.click();
    const landing = await opened;
    await hydrated(landing);
    await expect(landing.getByLabel('Email address')).toHaveValue('');
    await expect(landing.getByRole('checkbox',{name:new RegExp(partnerName)})).not.toBeChecked();
    expect((await partner.call(`/api/contacts/search?address=${encodeURIComponent(email)}`,{cookie:partnerCookie}).then(response=>json(response,200))).contacts).toEqual([]);
    expect((await sourceReport()).partners).toEqual([{name:partnerName,origin:partner.runtime.url,gainedHere:0,gainedByPartner:0,disconnected:false}]);
    expect((await partnerReport()).partners).toEqual([{name:sourceName,origin:source.runtime.url,gainedHere:0,gainedByPartner:0,disconnected:false}]);

    await availableTransport(partner);
    await submit(landing,email);
    await expect(landing.getByRole('status')).toBeVisible();
    await expect(landing.getByRole('link',{name:sourceName})).toHaveCount(0);
    const message = edge.sends.findLast(send => send.to === email && send.body.subject === `Confirm your ${partnerName} subscription`);
    expect(Boolean(message)).toBe(true);
    const text = message!.body.content.find((part: {type:string}) => part.type === 'text/plain').value;
    const confirmation = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(text)![0];
    await landing.goto(partner.local(confirmation));
    expect((await partnerReport()).partners[0].gainedHere).toBe(0);
    expect((await sourceReport()).partners[0].gainedByPartner).toBe(0);
    const confirmed = landing.waitForResponse(result => result.request().method() === 'POST' && new URL(result.url()).pathname.startsWith('/consent/confirm/'));
    await landing.getByRole('button',{name:'Confirm subscription'}).click();
    expect((await confirmed).status()).toBe(200);
    const replay = () => fetch(partner.local(confirmation),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'});
    expect((await replay()).status).toBe(410);

    const [sent, received] = await Promise.all([sourceReport(),partnerReport()]);
    expect(sent.partners[0]).toMatchObject({gainedHere:0,gainedByPartner:1});
    expect(received.partners[0]).toMatchObject({gainedHere:1,gainedByPartner:0});
    expect(sent.channels.find((row: {channel:string}) => row.channel === 'email').closing).toBe(0);
    expect(received.channels.find((row: {channel:string}) => row.channel === 'email').closing).toBe(1);
    expect(JSON.stringify([sent.partners,received.partners]).includes(email)).toBe(false);
    const {from,to} = received;
    const reference = recommendationUrl.searchParams.get('recommendedBy')!;
    const signature = (secret: string) => createHmac('sha256',secret)
      .update(`mango-recommendation-report-v1\0${reference}\0${from}\0${to}`).digest('base64url');
    const sharedReport = (proof?: string) => partner.call(`/partner-recommendations/report?${new URLSearchParams({from,to})}`,{
      headers:{'X-Mango-Recommendation':reference,...(proof ? {Authorization:`Bearer ${proof}`} : {})},
    });
    expect((await sharedReport()).status).toBe(401);
    expect((await sharedReport(signature(randomBytes(32).toString('base64url')))).status).toBe(401);
    expect(await json(await sharedReport(signature(pairing)),200)).toEqual({confirmed:1});

    for (const [site,name,counts] of [[source,partnerName,['0','1']],[partner,sourceName,['1','0']]] as const) {
      await openPage(owner,site.runtime.url+'/app/insights');
      const row = owner.getByRole('table',{name:'Partner recommendation totals'}).getByRole('row',{name:new RegExp(name)});
      await expect(row.getByRole('cell')).toHaveText([...counts]);
    }

    const pending = 'pending-referral@example.test';
    await openPage(landing,recommendationUrl.href);
    await availableTransport(partner);
    await submit(landing,pending);
    expect(await partner.count('newsletter_partner_signups')).toBe(1);
    await openPage(owner,partner.runtime.url+'/app/audience');
    await owner.getByRole('button',{name:`Edit ${sourceName}`}).click();
    await owner.getByRole('button',{name:'Disconnect partner',exact:true}).click();
    await owner.getByRole('button',{name:'Confirm disconnection'}).click();
    await expect(owner.getByText('Partner disconnected.',{exact:true})).toBeVisible();
    expect(await partner.count('newsletter_partner_signups')).toBe(0);
    expect((await sharedReport(signature(pairing))).status).toBe(401);
    expect((await sourceReport()).partners[0].gainedByPartner).toBeNull();
    const pendingMessage = edge.sends.findLast(send => send.to === pending);
    const pendingText = pendingMessage!.body.content.find((part: {type:string}) => part.type === 'text/plain').value;
    const pendingConfirmation = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(pendingText)![0];
    expect((await fetch(partner.local(pendingConfirmation),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'})).status).toBe(200);
    const disconnected = await partnerReport();
    expect(disconnected.partners[0]).toMatchObject({gainedHere:1,gainedByPartner:null,disconnected:true});
    expect(disconnected.channels.find((row: {channel:string}) => row.channel === 'email').closing).toBe(2);
  } finally {
    await Promise.allSettled([owners.close(),readers.close(),source.runtime.close(),partner.runtime.close(),edge.close()]);
  }
});
