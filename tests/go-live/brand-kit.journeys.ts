import {expect, test} from '@playwright/test';
import {openPage, reloadPage} from '../support/navigation';
import {providerEdge} from './edge';
import {eventSigner} from './sendgrid-events';
import {approve, confirmedContact, installation, json, rule, sender} from './harness';

test('[BUILD-003] review storefront branding, start an email template and preserve approved content',async ({page}) => {
  const website = 'https://brand-garden.example.test/store';
  const logo = 'https://brand-garden.example.test/assets/logo.png';
  const social = 'https://garden-community.example.test/mango';
  const seen: unknown[] = [];
  const edge = await providerEdge({ links:{[website]:{},[logo]:{},[social]:{}}, incumbent:async (url,request,response) => {
    if (url.href !== website || request.method !== 'GET') return false;
    seen.push({cookie:request.headers.cookie,authorization:request.headers.authorization,referer:request.headers.referer});
    response.writeHead(200,{'Content-Type':'text/html'});
    response.end(`<!doctype html><meta name="theme-color" content="#174433">
      <link rel="stylesheet" href="/styles.css"><style>body{font-family:"Open Sans",sans-serif}
      h1{font-family:Georgia,serif;color:#dbc48d}</style>
      <img alt="Garden logo" src="/assets/logo.png" width="400" height="100"><script src="/theme.js"></script>`);
    return true;
  }});
  const site = await installation(edge,eventSigner(),{networkHosts:['brand-garden.example.test','garden-community.example.test']});
  try {
    const cookie = await site.open();
    const brandPath = '/api/settings/brand-kit';
    const getKit = () => site.call(brandPath,{cookie}).then(response => json(response,200));
    const start = () => site.call('/api/campaign-templates/starter-newsletter/start',{method:'POST',cookie})
      .then(response => json(response,201));
    const read = (campaignId: string) => site.call('/api/campaigns/' + campaignId,{cookie}).then(response => json(response,200));
    const original = await start();
    const originalBody = (await read(original.campaignId)).revision.emailBody;
    await json(await site.call(brandPath + '/proposal',{method:'POST',body:{website}}),401);
    await json(await site.call(brandPath + '/proposal',{method:'POST',cookie,body:{website:'http://brand-garden.example.test/store'}}),400);
    const author = await site.open('brand-author@example.test','brand-author');
    await json(await site.call('/api/operators/brand-author/role',{method:'PUT',cookie,body:{role:'author'}}),200);
    await json(await site.call(brandPath + '/proposal',{method:'POST',cookie:author,body:{website}}),403);
    expect(seen).toEqual([]);

    const separator = cookie.indexOf('=');
    await page.context().addCookies([{name:cookie.slice(0,separator),value:cookie.slice(separator + 1),url:site.runtime.url}]);
    await openPage(page,site.runtime.url + '/app/settings');
    const panel = page.getByRole('region',{name:'Brand kit',exact:true});
    await panel.getByLabel('Storefront page URL').fill(website);
    await panel.getByRole('button',{name:'Suggest from storefront'}).click();
    await expect(panel.getByLabel('Logo URL')).toHaveValue(logo);
    await expect(panel.getByLabel('Logo width (px)')).toHaveValue('160');
    await expect(panel.getByLabel('Logo height (px)')).toHaveValue('40');
    await expect(panel.getByLabel('Primary color')).toHaveValue('#174433');
    await expect(panel.getByLabel('Secondary color')).toHaveValue('#dbc48d');
    await expect(panel.getByLabel('Heading font stack')).toHaveValue('georgia, times new roman, serif');
    await expect(panel.getByLabel('Body font stack')).toHaveValue('open sans, arial, helvetica, sans-serif');
    expect(seen).toEqual([{cookie:undefined,authorization:undefined,referer:undefined}]);
    expect(await getKit()).toEqual({kit:null,version:0});
    const pending = await start();
    expect((await read(pending.campaignId)).revision.emailBody).toBe(originalBody);

    await panel.getByLabel('Brand footer').fill('Grown & packed by our garden.');
    await panel.getByLabel('Website button style').selectOption('square');
    await panel.getByRole('button',{name:'Add social link'}).click();
    await panel.getByLabel('Social link 1 label').fill('Garden community');
    await panel.getByLabel('Social link 1 URL').fill(social);
    await panel.getByRole('button',{name:'Save brand kit'}).click();
    await expect(panel.getByRole('status')).toHaveText('Brand kit saved.');
    const first = await getKit();
    const hosts = await json(await site.call('/api/settings/link-hosts',{cookie}),200);
    expect(hosts.sources).toEqual(expect.arrayContaining([
      {host:new URL(website).hostname,source:'Brand kit'}, {host:new URL(social).hostname,source:'Brand kit'},
    ]));

    await json(await site.call('/api/settings/sender',{method:'PUT',cookie,body:sender}),200);
    await site.control('/_golive/sender-evidence');
    await confirmedContact(site,edge,cookie,'brand-reader@example.test','Garden reader');
    const branded = await start();
    const clock = await site.control('/_golive/clock',{hold:true});
    await json(await site.call('/api/campaign-revisions/' + branded.revisionId,{method:'PATCH',cookie,body:{
      inclusionRuleJson:rule(['brand-reader@example.test']),
      steps:[{channel:'email',timezone:'Australia/Brisbane',scheduledAt:new Date(clock.now+3_600_000).toISOString(),
        sendByAt:new Date(clock.now+7_200_000).toISOString(),whyThisTime:'Owner chose this time'}],
    }}),200);
    const {revision} = await read(branded.campaignId);
    expect(revision.emailBody).toContain(logo);
    expect(revision.emailBody).toContain('width="160" height="40"');
    expect(revision.emailBody).toContain('#174433');
    expect(revision.emailBody).toContain('#dbc48d');
    expect(revision.emailBody).toContain('font-family:open sans, arial, helvetica, sans-serif');
    expect(revision.emailBody).toContain('font-family:georgia, times new roman, serif');
    expect(revision.emailBody).toContain('border-radius:0');
    expect(revision.emailBody).toContain('Grown &amp; packed by our garden.');
    expect(revision.emailText).toContain('Garden community (' + social + ')');
    await approve(site,cookie,branded);
    const approved = (await read(branded.campaignId)).revision;
    const template = await json(await site.call('/api/campaign-templates',{method:'POST',cookie,
      body:{revisionId:branded.revisionId,name:'Garden newsletter'}}),201);

    await reloadPage(page);
    await expect(panel.getByLabel('Logo URL')).toHaveValue(logo);
    await panel.getByLabel('Primary color').fill('#224488');
    await panel.getByRole('button',{name:'Save brand kit'}).click();
    await expect(panel.getByRole('status')).toHaveText('Brand kit saved.');
    await json(await site.call(brandPath,{method:'PUT',cookie,body:first}),409);
    const next = await start();
    expect((await read(next.campaignId)).revision.emailBody).toContain('#224488');
    const reused = await json(await site.call(`/api/campaign-templates/${template.id}/start`,{method:'POST',cookie}),201);
    expect((await read(reused.campaignId)).revision.emailBody).toBe(approved.emailBody);
    expect((await read(branded.campaignId)).revision).toMatchObject({state:'approved',emailBody:approved.emailBody,emailText:approved.emailText});
    expect((await read(original.campaignId)).revision.emailBody).toBe(originalBody);
    expect(seen).toHaveLength(1);
    expect(edge.unexpected).toEqual([]);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
