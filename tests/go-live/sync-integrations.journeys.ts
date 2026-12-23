import {proveCustomProperties} from './custom-property-journey';
import {mailchimpEdge,mailchimpMember} from './mailchimp-edge';
import {optOutPrecedenceJourney} from './opt-out-precedence-journey';
import AxeBuilder from '@axe-core/playwright';
import {openPage} from '../support/navigation';
import {manualEntryJourney} from './manual-entry-journey';
import {proveReviewLoyalty} from './review-loyalty-journey';
import {proveCustomEvents} from './custom-event-journey';
import { test, expect } from '@playwright/test';
import { providerEdge } from './edge';
import { event, eventSigner } from './sendgrid-events';
import { activityJourney } from './activity-log';
import { installation, json, sender, availableTransport, confirmedContact, draftCampaign, approve, dispatch, signedPost } from './harness';

/** A Mailchimp unsubscribe under the other spelling of an accented domain stops the reader, also after they joined again.
 * Its own installation: joining again takes the database's time, which the longer journey below leaves behind. */
async function accentedMailchimpJourney() {
  const incumbent = mailchimpEdge({pageSize: 2}), edge = await providerEdge({incumbent: incumbent.handle});
  const site = await installation(edge, eventSigner(), {networkHosts: ['us24.api.mailchimp.com']});
  try {
    const cookie = await site.open();
    const confirm = async (to: string, page: string) => {
      const message = edge.sends.findLast(send => send.to === to)!;
      const link = new RegExp(`https://\\S+/${page}/\\S+`).exec(message.body.content.find((part: any) => part.type === 'text/plain').value)![0];
      expect((await fetch(site.local(link), {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: 'confirm=true'})).status).toBe(200);
    };
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    await json(await site.call('/api/settings/sender/confirmation', {method: 'POST', cookie, body: {}}), 202);
    await confirm('owner@example.test', 'sender-check');
    await json(await site.call('/api/settings/incumbent-restrictions', {method: 'POST', cookie,
      body: {dataCenter: incumbent.dataCenter, audienceId: incumbent.audienceId, apiKey: 'synthetic-mango-2499', consent: true}}), 201);
    const [here, there] = ['xn--bcher-kva.example', 'b\u00fccher.example'].map(domain => ['synthetic-mango-2408', domain].join('@'));
    const member = mailchimpMember(there, 'unsubscribed');
    const status = async () => (await site.rows(`SELECT email_status FROM contacts WHERE email='${here}'`)).map(row => row.email_status);
    const unsubscribeThere = async () => {
      member.last_changed = new Date((await site.control('/_golive/clock')).now).toISOString();
      await json(await site.call('/api/settings/incumbent-restrictions/sync', {method: 'POST', cookie}), 200);
      expect(await status()).toEqual(['unsubscribed']);
    };
    await confirmedContact(site, edge, cookie, here, 'Accented garden reader');
    incumbent.members.push(member);
    await unsubscribeThere();
    await availableTransport(site);
    const asked = () => edge.sends.filter(send => send.to === here).length, before = asked();
    const {disclosure} = await json(await site.call('/subscribe/info'), 200);
    await json(await site.call('/subscribe', {method: 'POST', headers: {'CF-Connecting-IP': '198.51.100.61'}, body: {email: here, consent: true, disclosure}}), 202);
    await expect.poll(asked, {timeout: 20_000}).toBe(before + 1);
    await confirm(here, 'consent/confirm');
    expect(await status()).toEqual(['subscribed']);
    await unsubscribeThere();
    expect(edge.unexpected).toEqual([]);
  } finally {await site.runtime.close(); await edge.close();}
}

test('[CONT-014][CONT-026][CONT-025] [INT-007][INT-014][INT-011][OPER-007][CONT-004][CONT-006] scoped custom events and client sync, replayable refusals and last-moment send suppression', async ({page: browserPage}, info) => {
  await test.step('A Mailchimp unsubscribe in either spelling of an accented domain', accentedMailchimpJourney);
  const incumbent=mailchimpEdge({pageSize:2});
  const edge = await providerEdge({incumbent:incumbent.handle}), signer = eventSigner(), site = await installation(edge, signer,{sms:true,networkHosts:['us24.api.mailchimp.com']});
  try {
    const cookie = await site.open();
    await browserPage.context().addCookies([{name:cookie.split('=')[0],value:cookie.split('=')[1],url:site.runtime.url}]);
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    const signedInEntry=await site.call('/signin',{cookie});
    expect(signedInEntry.status).toBe(303);
    expect(signedInEntry.headers.get('Location')).toBe('/app');
    for(const [target,expected] of [['/app/audience?view=contacts','/app/audience?view=contacts'],['https://outside.example/path','/app'],['//outside.example/path','/app'],['/signin','/app']]) {
      const response=await site.call('/signin?returnTo='+encodeURIComponent(target),{cookie});
      expect(response.status).toBe(303);expect(response.headers.get('Location')).toBe(expected);
    }
    const entryErrors:string[]=[];
    browserPage.on('pageerror',error=>entryErrors.push(error.message));
    browserPage.on('console',message=>{if(message.type()==='error'&&/hydration|hydrated.*match/i.test(message.text()))entryErrors.push(message.text());});
    for(const width of [1440]) {
      await browserPage.setViewportSize({width,height:1000});await openPage(browserPage,site.runtime.url+'/signin');
      await expect(browserPage).toHaveURL(site.runtime.url+'/app');
      await expect(browserPage.getByRole('heading',{name:'Sign in to Mango',exact:true})).toHaveCount(0);
      expect(await browserPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      expect((await new AxeBuilder({page:browserPage}).analyze()).violations.filter(v=>v.impact==='serious'||v.impact==='critical')).toEqual([]);
      await browserPage.screenshot({path:info.outputPath('signed-in-entry-'+width+'.png'),fullPage:true});
    }
    expect(entryErrors).toEqual([]);

    await json(await site.call('/api/settings/sender/confirmation', {method: 'POST', cookie, body: {}}), 202);
    const message = edge.sends.findLast(send => send.to === 'owner@example.test')!;
    const check = /https:\/\/\S+\/sender-check\/\S+/.exec(message.body.content.find((part: any) => part.type === 'text/plain').value)![0];
    // Pressing Confirm twice confirms once.
    for (let press = 0; press < 2; press++) expect((await fetch(site.local(check), {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: 'confirm=true'})).status).toBe(200);
    const created = await json(await site.call('/api/settings/integrations', {method: 'POST', cookie,
      body: {name: 'Coffer donor sync', scopes: ['contacts:read', 'contacts:write', 'events:read', 'campaigns:send']}}), 201);
    const headers = {Authorization: `Bearer ${created.token}`};
    const api = (path: string, method = 'GET', body?: unknown) => site.call('/api/integrations/v1' + path, {headers, method, body});
    expect((await site.call('/api/operator', {headers})).status).toBe(401);
    const inventory = await json(await site.call('/api/settings/integrations', {cookie}), 200);
    expect(JSON.stringify(inventory)).not.toContain(created.token);
    const consent = {source: 'Coffer signup', evidence: 'Please send the monthly Mango Garden newsletter.', brandOrLegalSender: 'Mango Garden',
      messageCategory: 'newsletter', frequencyDisclosure: 'Monthly', destinationJurisdiction: 'AU', consentVersion: 'v1', occurredAt: new Date(Date.now() - 1000).toISOString()};
    const contact = {email: 'alex@example.test', displayName: 'Alex River', segmentName: 'Coffer donors', fields: {cofferDonorId: 'alex'}, tags: ['donor'], subscribe: true, consent};
    await availableTransport(site);
    const first = await json(await api('/contacts', 'PUT', contact), 200);
    const replay = await json(await api('/contacts', 'PUT', {...contact, email: ' ALEX@example.test '}), 200);
    expect(replay.contact.id).toBe(first.contact.id);
    expect(replay.contact).toMatchObject({email: 'alex@example.test', emailStatus: 'pending', fields: {cofferDonorId: 'alex'}, tags: ['donor']});
    await availableTransport(site);
    await json(await api('/contacts', 'PUT', {...contact, email: 'blair@example.test', displayName: 'Blair Lane', segmentName: 'Coffer follow-up donors'}), 200);
    for(const email of ['alex@example.test','blair@example.test']){
      const confirmations=edge.sends.filter(send=>send.to===email&&send.body.subject==='Confirm your Mango Garden subscription');expect(confirmations).toHaveLength(1);
      const link=/https:\/\/\S+\/consent\/confirm\/\S+/.exec(confirmations[0].body.content.find((part:any)=>part.type==='text/plain').value)![0];
      expect((await fetch(site.local(link),{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'confirm=true'})).status).toBe(200);
      expect((await json(await api('/contacts?email='+encodeURIComponent(email)),200)).contacts[0].emailStatus).toBe('subscribed');
    }
    const refusedAddress = ['synthetic-mango-2001', 'example.test'].join('@');
    const destinationRecords = (email: string) => site.rows(`SELECT kind,id FROM (WITH destination_contacts AS (
      SELECT id FROM contacts WHERE email='${email}'
      UNION SELECT contact_id FROM contact_email_addresses WHERE email='${email}'
    ), destination_evidence AS (
      SELECT id FROM consent_evidence WHERE destination='${email}' OR contact_id IN (SELECT id FROM destination_contacts)
    )
      SELECT 'contact' AS kind,id FROM contacts WHERE id IN (SELECT id FROM destination_contacts)
      UNION ALL SELECT 'address',id FROM contact_email_addresses WHERE email='${email}'
      UNION ALL SELECT 'profile',contact_id FROM integration_contact_profiles WHERE contact_id IN (SELECT id FROM destination_contacts)
      UNION ALL SELECT 'consent',id FROM consent_evidence WHERE id IN (SELECT id FROM destination_evidence)
      UNION ALL SELECT 'confirmation',id FROM consent_confirmations
        WHERE contact_id IN (SELECT id FROM destination_contacts) OR consent_evidence_id IN (SELECT id FROM destination_evidence)) ORDER BY kind,id`);
    // The same read sees the supported subscription's durable records.
    expect((await destinationRecords(contact.email)).map(row => row.kind)).toEqual(expect.arrayContaining(['contact', 'address', 'profile', 'consent', 'confirmation']));
    expect((await json(await api('/contacts?email=' + encodeURIComponent(refusedAddress)), 200)).contacts).toEqual([]);
    expect(await destinationRecords(refusedAddress)).toEqual([]);
    expect(await json(await api('/contacts', 'PUT', {...contact, email: refusedAddress, consent: undefined}), 400)).toEqual({error: 'consent_evidence_required'});
    expect((await json(await api('/contacts?email=' + encodeURIComponent(refusedAddress)), 200)).contacts).toEqual([]);
    expect(await destinationRecords(refusedAddress)).toEqual([]);
    expect(edge.sends.filter(send => send.to === refusedAddress)).toEqual([]);
    expect(JSON.stringify(edge.relaySends)).not.toContain(refusedAddress);
    const refusedAudit = await json(await site.call('/api/settings/integrations/audit?limit=100', {cookie}), 200);
    expect(refusedAudit.audit).toContainEqual(expect.objectContaining({credentialId: created.credential.id, operation: 'api.contacts.put', status: 400, outcome: 'denied'}));
    await proveCustomEvents(site,cookie,first.contact.id,first.contact.segmentIds[0],browserPage,info);
    const reader = await json(await site.call('/api/settings/integrations', {method: 'POST', cookie, body: {name: 'Read only', scopes: ['contacts:read']}}), 201);
    expect((await site.call('/api/integrations/v1/contacts', {method: 'PUT', headers: {Authorization: `Bearer ${reader.token}`}, body: contact})).status).toBe(403);
    const firstDue = new Date(Date.now() + 30000);
    const sent = await json(await site.call('/api/campaigns', {method: 'POST', cookie, body: {}}), 201);
    const inclusionRuleJson = JSON.stringify({version: 1, operator: 'all', predicates: [{sourceType: 'contact', field: 'id', comparator: 'in', value: [first.contact.id]}]});
    await json(await site.call(`/api/campaign-revisions/${sent.revisionId}`, {method: 'PATCH', cookie, body: {
      name: 'Thank you donors', emailSubject: 'Thank you for growing with us', preheader: 'A note from the garden', emailBody: '<p>Thank you for supporting the garden. <a href="https://shop.example.test/visit">Plan a visit</a></p>', trackingEnabled: true,
      audienceRule: 'Coffer donors', inclusionRuleJson, exclusionRulesJson: '[]', messageCategory: 'newsletter',
      steps: [{channel: 'email', timezone: 'Australia/Brisbane', scheduledAt: firstDue.toISOString(), sendByAt: new Date(firstDue.getTime() + 3600000).toISOString(), whyThisTime: 'Owner chose this time'}],
    }}), 200);
    const senderKey = await json(await site.call('/api/settings/integrations', {method: 'POST', cookie, body: {name: 'Approved segment sender', scopes: ['campaigns:send']}}), 201);
    const send = () => site.call(`/api/integrations/v1/campaigns/${sent.campaignId}/send`, {method: 'POST', headers: {Authorization: `Bearer ${senderKey.token}`}, body: {revisionId: sent.revisionId, segmentId: first.contact.segmentIds[0]}});
    expect((await send()).status).toBe(409);
    await approve(site, cookie, sent);
    // Approval also queues the step's own dispatch for its real due instant, which would complete the
    // campaign first. Reach the due instant on the Worker clock alone so the integration send leads;
    // both commands share one dispatch idempotency key, so the later approval command is fenced.
    const beforeDue = await site.control('/_golive/clock');
    await site.control('/_golive/clock', {advanceMs: firstDue.getTime() - beforeDue.now + 1});
    await json(await send(), 202);
    expect((await dispatch(site, sent.campaignId, firstDue))[0].transport_disposition).toBe('accepted');
    const delivered = edge.sends.findLast(send => send.to === 'alex@example.test' && send.body.headers?.['List-Unsubscribe'])!;
    const html = delivered.body.content.find((part: any) => part.type === 'text/html').value;
    const unsubscribe = /href="(https:\/\/[^\"]+\/unsubscribe\/[^\"]+)"[^>]*>Unsubscribe<\/a>/.exec(html)![1].replaceAll('&amp;', '&');
    // A CRM agent learns who showed interest without an operator session; a reader the report only counts is named here.
    const interest = await json(await site.call('/api/settings/integrations', {method: 'POST', cookie, body: {name: 'CRM agent', scopes: ['clicks:read']}}), 201);
    const clicks = (token = interest.token) => site.call(`/api/integrations/v1/campaigns/${sent.campaignId}/clicks`, {headers: {Authorization: `Bearer ${token}`}});
    expect(await json(await clicks(reader.token), 403)).toEqual({error: 'insufficient_scope', requiredScope: 'clicks:read'});
    expect(await json(await clicks(), 200)).toMatchObject({coverage: 'tracked', clickers: [], unnamedClicks: 0});
    const visit = /href="(https:\/\/[^"]+\/l\/[^"]+)"/.exec(html)![1].replaceAll('&amp;', '&');
    for (const agent of ['Mozilla/5.0 Garden reader', 'Barracuda LinkProtect']) expect((await fetch(site.local(visit), {redirect: 'manual', headers: {'User-Agent': agent}})).status).toBe(302);
    expect(await json(await clicks(), 200)).toMatchObject({coverage: 'tracked', unnamedClicks: 0, nextCursor: null, clickers: [
      {contactId: first.contact.id, email: 'alex@example.test', emailStatus: 'subscribed', clicks: 1, links: [{destinationUrl: expect.stringContaining('https://shop.example.test/visit'), clicks: 1}]}]});
    // Another application's tag survives, a repeat changes nothing, and a tag alone never creates a contact.
    for (let repeat = 0; repeat < 2; repeat++) expect((await json(await api('/contacts', 'PUT', {email: 'alex@example.test', addTags: ['in-deal']}), 200)).contact).toMatchObject({emailStatus: 'subscribed', tags: ['donor', 'in-deal']});
    expect((await json(await api('/contacts', 'PUT', {email: 'alex@example.test', removeTags: ['in-deal']}), 200)).contact.tags).toEqual(['donor']);
    expect(await json(await api('/contacts', 'PUT', {email: 'stranger@example.test', addTags: ['in-deal']}), 404)).toEqual({error: 'contact_not_found'});
    expect(await destinationRecords('stranger@example.test')).toEqual([]);
    const nextDue = new Date((await site.control('/_golive/clock')).now + 7000);
    const queued = await draftCampaign(site, cookie, 'Next donor update', ['blair@example.test'], nextDue);
    await approve(site, cookie, queued);
    expect((await fetch(site.local(unsubscribe))).status).toBe(200);
    expect((await json(await api('/events?cursor=0'), 200)).events).toEqual([]);
    expect((await fetch(site.local(unsubscribe), {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: 'confirm=true'})).status).toBe(200);
    const refusal = {email: 'blair@example.test', reason: 'Coffer donor chose no email', idempotencyKey: 'coffer:blair:consent-2'};
    await json(await api('/suppressions', 'POST', refusal), 200);
    await json(await api('/suppressions', 'POST', refusal), 200);
    const page = await json(await api('/events?cursor=0&limit=1'), 200);
    expect(page.events).toHaveLength(1);
    expect(page.events[0]).toMatchObject({type: 'unsubscribe', email: 'alex@example.test'});
    expect(await json(await api('/events?cursor=0&limit=1'), 200)).toEqual(page);
    const tail = await json(await api('/events?cursor=' + page.nextCursor), 200);
    expect(tail.events.filter((value: any) => value.type === 'suppression' && value.email === refusal.email)).toHaveLength(1);
    await json(await api('/contacts', 'PUT', contact), 200);
    expect((await json(await api('/contacts?email=alex%40example.test'), 200)).contacts[0].emailStatus).toBe('unsubscribed');
    const dispositions = await dispatch(site, queued.campaignId, nextDue);
    expect(dispositions.map(row => [row.email, row.transport_disposition])).toEqual([['blair@example.test', 'skipped']]);
    expect(edge.sends.filter(send => send.body.headers?.['List-Unsubscribe'])).toHaveLength(1);
    const facts = Buffer.from(JSON.stringify([event('bounce', 'alex@example.test', Date.now(), 'prior-mail', {}, {type: 'bounce'}), event('spamreport', 'blair@example.test', Date.now(), 'other-mail', {})]));
    expect(await signedPost(site, '/webhooks/mail/sendgrid', facts, signer.headers(facts))).toBe(204);
    const changes = await json(await api('/events?cursor=' + tail.nextCursor), 200);
    expect(changes.events.map((value: any) => value.type)).toEqual(expect.arrayContaining(['bounce', 'complaint']));
    await json(await site.call(`/api/settings/integrations/${created.credential.id}`, {method: 'DELETE', cookie}), 200);
    expect((await api('/contacts?email=alex%40example.test')).status).toBe(401);
    const audit = await json(await site.call('/api/settings/integrations/audit?limit=100', {cookie}), 200);
    expect(audit.audit.some((entry: any) => entry.status === 403)).toBe(true);
    expect(audit.audit.some((entry: any) => entry.credentialId === created.credential.id && entry.status === 401)).toBe(true);
    expect(JSON.stringify(audit)).not.toContain(created.token);
    await activityJourney(site, edge, cookie, browserPage, info, {sent});
    await manualEntryJourney(site,edge,cookie,browserPage,info);
    await proveReviewLoyalty(site,cookie,browserPage,info,edge);
    await proveCustomProperties(site,cookie,browserPage,info,edge);
    await test.step('Opt-out precedence — complete acceptance',()=>optOutPrecedenceJourney(site,edge,incumbent,signer,cookie,browserPage,info));
    expect(edge.unexpected).toEqual([]);
  } finally {await site.runtime.close(); await edge.close();}
  const managedEdge = await providerEdge(), managed = await installation(managedEdge, eventSigner(), {managed: 'none'});
  try {
    const cookie = await managed.open();
    const key = await json(await managed.call('/api/settings/integrations', {method: 'POST', cookie, body: {name: 'Managed segment sender', scopes: ['campaigns:send']}}), 201);
    expect((await managed.call('/api/integrations/v1/campaigns/unapproved/send', {method: 'POST', headers: {Authorization: `Bearer ${key.token}`},
      body: {revisionId: 'unapproved', segmentId: 'unavailable-segment'}})).status).toBe(503);
    expect(managedEdge.sends).toEqual([]);
    expect(managedEdge.relaySends).toEqual([]);
  } finally {await managed.runtime.close(); await managedEdge.close();}
});
