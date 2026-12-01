import { expect, test } from '@playwright/test';
import { productConfig } from '../../src/ext/config';
import { hydrated, openPage } from '../support/navigation';
import { providerEdge } from './edge';
import { approve, confirmedContact, draftCampaign, installation, json, sender } from './harness';
import { eventSigner } from './sendgrid-events';

function tenIn(day: string, timeZone: string) {
  const utc = Date.parse(`${day}T10:00:00Z`);
  const offset = new Intl.DateTimeFormat('en', {timeZone, timeZoneName:'longOffset'})
    .formatToParts(utc).find(part => part.type === 'timeZoneName')!.value;
  if (offset === 'GMT') return utc;
  const [,sign,hours,minutes] = /^GMT([+-])(\d{2}):(\d{2})$/.exec(offset)!;
  return utc - (sign === '+' ? 1 : -1) * (Number(hours) * 60 + Number(minutes)) * 60_000;
}

test('[CAMP-013] email hands off at the approved local time in each recipient zone', async ({page}) => {
  page.setDefaultTimeout(45_000);
  page.setDefaultNavigationTimeout(150_000);
  const edge = await providerEdge(), signer = eventSigner();
  const site = await installation(edge, signer).catch(async error => {await edge.close(); throw error;});
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method:'PUT', cookie, body:sender}), 200);
    await json(await site.call('/api/settings/sender/confirmation', {method:'POST', cookie, body:{}}), 202);
    const checkMail = edge.sends.at(-1)!.body.content.find((part:{type:string}) => part.type === 'text/plain').value;
    const checkLink = /https:\/\/\S+\/sender-check\/\S+/.exec(checkMail)![0];
    expect((await fetch(site.local(checkLink), {method:'POST',
      headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'confirm=true'})).status).toBe(200);
    const readers = [
      {email:'fallback@example.test', zone:null},
      {email:'ny@example.test', zone:'America/New_York'},
      {email:'chicago@example.test', zone:'America/Chicago'},
      {email:'la@example.test', zone:'America/Los_Angeles'},
    ];
    for (const {email} of readers) await confirmedContact(site, edge, cookie, email, email);
    const {now} = await site.control('/_golive/clock', {hold:true});
    const day = new Date(now + 4 * 86_400_000).toISOString().slice(0,10);
    const due = readers.map(({email, zone}) => ({email, zone:zone ?? productConfig.storeTimezone,
      at:tenIn(day, zone ?? productConfig.storeTimezone)})).sort((a,b) => a.at - b.at);
    const contacts = (await json(await site.call('/api/audience', {cookie}), 200)).contacts;
    const contactId = (email:string) => contacts.find((item:{email:string}) => item.email === email).id;
    const setZone = async (email:string, timeZone:string, recordedAt = now) => {
      await json(await site.call(`/api/contacts/${contactId(email)}/email-time-zone`, {method:'PATCH', cookie,
        body:{evidence:{timeZone, source:'Recipient confirmed their time zone', recordedAt:new Date(recordedAt).toISOString()}}}), 200);
    };
    await setZone('ny@example.test', 'America/New_York');
    await setZone('la@example.test', 'America/Los_Angeles', now - 366 * 86_400_000);

    const [name,value] = cookie.split('=');
    await page.context().addCookies([{name,value,url:site.runtime.url}]);
    await page.addInitScript(() => localStorage.setItem('mango-time-zone', 'UTC'));
    await openPage(page, `${site.runtime.url}/app/audience/${contactId('chicago@example.test')}`);
    await page.getByLabel('Recipient time zone').selectOption('America/Chicago');
    await page.getByLabel('Location evidence source').fill('Recipient survey');
    await page.getByLabel(/When the location was recorded/).fill(new Date(now - 60_000).toISOString().slice(0,16));
    await page.getByRole('button', {name:'Save email time zone'}).click();
    await expect(page.getByText('Email time zone saved.')).toBeVisible({timeout:30_000});
    await expect(page.getByText(/America\/Chicago, recorded/)).toBeVisible();

    const campaign = await draftCampaign(site, cookie, 'Local morning letter', readers.map(reader => reader.email), new Date(due[0].at));
    const path = `/api/campaigns/${campaign.campaignId}`;
    await openPage(page, `${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`, {waitUntil:'domcontentloaded'});
    const basis = page.getByRole('combobox', {name:'Delivery time basis', exact:true});
    await basis.selectOption('recipient-local');
    await page.getByRole('button', {name:'Save changes', exact:true}).click();
    await expect(page.getByText(/2 of 4 eligible email recipients use the newsletter time zone/)).toBeVisible();
    await expect(page.getByText('Recipient-local approval cutoff')).toHaveCount(0);
    await setZone('la@example.test', 'America/Los_Angeles');

    let time = now;
    const advanceTo = async (at:number) => {
      await site.control('/_golive/clock', {advanceMs:at-time});
      time = at;
    };
    await advanceTo(due[0].at - 27 * 3_600_000);
    const approveButton = page.getByRole('button', {name:'Approve & schedule', exact:true});
    await approveButton.click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation.getByText(/1 of 4 eligible email recipients use the newsletter time zone/)).toBeVisible();
    await expect(confirmation.getByText(/inside the .* cutoff/)).toHaveCount(0);
    await advanceTo(due[0].at - 24 * 3_600_000);
    await confirmation.getByRole('button', {name:'Approve & schedule', exact:true}).click();
    await expect(page.getByText(/cutoff warning changed/)).toBeVisible();
    expect(await site.rows(`SELECT id FROM recipient_steps WHERE campaign_id='${campaign.campaignId}'`)).toEqual([]);

    const review = await json(await site.call(`${path}/checks`, {method:'POST', cookie,
      body:{revisionId:campaign.revisionId}}), 200);
    expect(review.blockers).toEqual([]);
    const warning = review.checks.find((check:{kind:string}) => check.kind === 'schedule.recipient-local-cutoff');
    expect(warning).toMatchObject({status:'advisory', blocking:false});
    expect(warning.detail).toContain(productConfig.storeTimezone);
    expect(warning.detail).not.toContain('America/');
    await page.reload({waitUntil:'domcontentloaded'});
    await hydrated(page);
    await expect(page.getByText(`cutoff for ${productConfig.storeTimezone}`, {exact:false})).toBeVisible();
    await approveButton.click();
    await expect(confirmation.getByText(`cutoff for ${productConfig.storeTimezone}`, {exact:false})).toBeVisible({timeout:30_000});
    await confirmation.getByRole('button', {name:'Approve & schedule', exact:true}).click();
    await expect.poll(async () => (await json(await site.call(path, {cookie}), 200)).campaign.state).toBe('scheduled');

    const frozen = async () => site.rows(`SELECT destination AS email, scheduled_at AS at, send_by_at AS deadline
      FROM recipient_steps WHERE campaign_id='${campaign.campaignId}' ORDER BY scheduled_at`);
    expect(await frozen()).toEqual(due.map(({email, at}) => ({email, at, deadline:at + 2 * 3_600_000})));
    await setZone('ny@example.test', productConfig.storeTimezone);
    await approve(site, cookie, campaign);
    expect(await frozen()).toEqual(due.map(({email, at}) => ({email, at, deadline:at + 2 * 3_600_000})));

    const handoffs = () => edge.sends.filter(send => send.body.headers?.['List-Unsubscribe']).map(send => send.to);
    const handedOffAt = async () => site.rows(`SELECT destination AS email, handed_off_at AS at
      FROM recipient_steps WHERE campaign_id='${campaign.campaignId}' AND handed_off_at IS NOT NULL ORDER BY handed_off_at`);
    for (const [index, recipient] of due.entries()) {
      await advanceTo(recipient.at - 1);
      await site.control('/_golive/cron');
      expect(handoffs()).toEqual(due.slice(0,index).map(row => row.email));
      await advanceTo(recipient.at);
      await site.control('/_golive/cron');
      await expect.poll(handedOffAt, {timeout:60_000}).toEqual(due.slice(0,index+1).map(({email, at}) => ({email, at})));
      expect(handoffs()).toEqual(due.slice(0,index+1).map(row => row.email));
    }
    await expect.poll(async () => (await json(await site.call(path, {cookie}), 200)).campaign.state).toBe('completed');
    expect(edge.unexpected).toEqual([]);
  } finally {
    await page.close();
    await site.runtime.close();
    await edge.close();
  }
});
