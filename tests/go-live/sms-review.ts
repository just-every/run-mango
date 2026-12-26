import {confirmSmsReply} from './sms-confirm-reply';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { json, rule, consent, type Installation } from './harness';
import { smsDisclosure, smsProgramme, smsSender } from './sms-bindings';
import { openPage } from '../support/navigation';
import type { providerEdge } from './edge';

/** MSG-005: review renders each SMS example with the programme identity, STOP text, frequency and exact segment count. */
export async function smsReviewJourney(site: Installation, edge: Awaited<ReturnType<typeof providerEdge>>, owner: string, page: Page, info: TestInfo, now: number) {
  const policy = smsProgramme(), disclosure = JSON.parse(smsDisclosure());
  // Record the earlier holder before jumping to noon. Cron can then send a due campaign,
  // which would share this confirmation's email slot while the clock is held.
  const before = await site.control('/_golive/clock');
  await json(await site.call('/api/contacts/consent', {method:'POST', cookie:owner, body:{...consent,
    contact:{email:'earlier-holder@example.test', phone:'+61433333333', displayName:'Earlier holder'}, occurredAt:new Date(before.now).toISOString()}}), 201);
  // Marketing texts follow the programme's quiet hours; review runs at Brisbane noon whatever the real hour.
  const clock = await site.control('/_golive/clock', {advanceMs:(43_200_000 - ((before.now + 36_000_000) % 86_400_000) + 86_400_000) % 86_400_000, hold:true});
  now = clock.now;
  await json(await site.call('/api/contacts/consent', {method:'POST', cookie:owner, body:{
    ...consent,permissionMethod:'in-person',affirmed:true,expressWrittenConsent:true, channel:'sms', smsProgram:policy.programme, brandOrLegalSender:policy.brand, messageCategory:policy.category, frequencyDisclosure:policy.frequency,
    destinationJurisdiction:policy.jurisdiction, consentText:disclosure.text, consentVersion:disclosure.version, captureSource:'Market stall text sign-up',
    timeZone:'Australia/Brisbane', locationSource:'operator-entry', locationRecordedAt:new Date(clock.now).toISOString(),
    contact:{email:'sms-reader@example.test', phone:'+61411111111', displayName:'SMS reader'}, occurredAt:new Date(clock.now).toISOString()}}), 201);
  await site.control('/_golive/cron');
  await expect.poll(async () => edge.sms.sends.length || JSON.stringify(await site.rows('SELECT purpose,state,reason FROM sms_service_messages')), {timeout:60000, intervals:[1000]}).toBe(1);
  await confirmSmsReply(site,edge);
  const { campaignId, revisionId } = await json(await site.call('/api/campaigns', {method:'POST', cookie:owner, body:{}}), 201);
  const at = new Date(now + 7200000);
  const smsBody = 'Seedlings are in at the Saturday market. Bring a pot.';
  await json(await site.call(`/api/campaign-revisions/${revisionId}`, {method:'PATCH', cookie:owner, body:{
    name:'Market text', smsBody, smsSender, audienceRule:'Named contacts', inclusionRuleJson:rule(['sms-reader@example.test']), exclusionRulesJson:'[]', messageCategory:policy.category,
    steps:[{channel:'sms', timezone:'Australia/Brisbane', scheduledAt:at.toISOString(), sendByAt:new Date(at.getTime() + 2 * 3600_000).toISOString(), whyThisTime:'Owner chose this time'}]}}), 200);
  await json(await site.call(`/api/campaigns/${campaignId}/checks`, {method:'POST', cookie:owner, body:{revisionId}}), 200);
  const detail = await json(await site.call(`/api/campaigns/${campaignId}/review`, {cookie:owner}), 200);
  const [example] = detail.smsPreview.examples;
  expect(example.destination).toContain('61411111111');
  for (const part of [smsBody, `${policy.brand} | ${policy.programme}`, policy.frequency, `Sender ${smsSender}`, 'Reply STOP to unsubscribe.', policy.support]) expect(example.text).toContain(part);
  expect(example.segments).toBeGreaterThanOrEqual(1);
  // A role without unmasked contact access reviews the same draft without recipient examples.
  const analyst = await site.open('sms-analyst@example.test', 'sms-analyst');
  await json(await site.call('/api/operators/sms-analyst/role', {method:'PUT', cookie:owner, body:{role:'analyst'}}), 200);
  const restricted = await json(await site.call(`/api/campaigns/${campaignId}/review`, {cookie:analyst}), 200);
  expect(restricted.smsPreview.examples).toEqual([]);
  expect(JSON.stringify(restricted)).not.toContain('61411111111');
  await page.context().clearCookies();
  await page.context().addCookies([{name:owner.split('=')[0], value:owner.split('=')[1], url:site.runtime.url}]);
  for (const width of [1440]) {
    await page.setViewportSize({width, height:1000});
    await openPage(page, `${site.runtime.url}/app/campaigns/${campaignId}/review`);
    const preview = page.locator('.preview-plain-text').filter({hasText:'Reply STOP to unsubscribe.'}).first();
    await expect(preview).toContainText(`${policy.brand} | ${policy.programme}`);
    await expect(preview).toContainText(policy.frequency);
    await expect(page.getByText(`${example.segments} SMS segments`)).toBeVisible();
    await preview.locator('xpath=..').screenshot({path:info.outputPath(`sms-review-${width}.png`)});
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  // The public form answers a number on the list and a new one alike. Only the new one is asked to confirm.
  const signUp = (phone: string) => site.call('/subscribe/sms', {method:'POST', body:{phone, consent:true, timeZone:'Australia/Brisbane', disclosure:smsDisclosure()}});
  const [known, fresh] = [await signUp('+61411111111'), await signUp('+61422222222')];
  expect([known.status, await known.text()]).toEqual([202, await fresh.text()]);
  const captured = () => site.rows("SELECT e.destination,r.status FROM consent_evidence e JOIN audience_signup_requests r ON r.id=e.id WHERE e.capture_method='hosted-sms-signup'");
  await expect.poll(captured, {timeout:20000}).toEqual([{destination:'+61422222222', status:'sent'}]);
  expect(await site.rows("SELECT key FROM oa_limits WHERE key GLOB 'signup-answered:*'")).toEqual([]);
  // A minute later the new holder joins without giving a name. The carrier's pause has elapsed too.
  await site.control('/_golive/clock', {advanceMs:60_000, hold:true});
  const texts = edge.sms.sends.length, form = await json(await site.call('/subscribe/info'), 200);
  expect((await site.call('/subscribe/sms', {method:'POST', headers:{'CF-Connecting-IP':'192.0.2.61'}, body:{phone:'+61433333333', consent:true,
    timeZone:'Australia/Brisbane', disclosure:form.sms.disclosure}})).status).toBe(202);
  await site.control('/_golive/cron');
  await expect.poll(async () => edge.sms.sends.length, {timeout:60000, intervals:[1000]}).toBe(texts + 1);
  const link = /https:\/\/\S+\/consent\/confirm\/\S+/.exec(edge.sms.sends.at(-1)!.body.messages[0].message)![0];
  expect((await fetch(site.local(link), {method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'confirm=true'})).status).toBe(200);
  await json(await site.call(`/api/campaign-revisions/${revisionId}`, {method:'PATCH', cookie:owner, body:{
    smsBody:`Hello {{displayName | fallback: gardener}}. ${smsBody}`, inclusionRuleJson:rule(['sms-reader@example.test','earlier-holder@example.test'])}}), 200);
  await json(await site.call(`/api/campaigns/${campaignId}/checks`, {method:'POST', cookie:owner, body:{revisionId}}), 200);
  const greeted = (await json(await site.call(`/api/campaigns/${campaignId}/review`, {cookie:owner}), 200)).smsPreview.examples.map((entry:{text:string}) => /Hello [^.]+/.exec(entry.text)?.[0]);
  expect(greeted.sort()).toEqual(['Hello SMS reader', 'Hello gardener']);
}
