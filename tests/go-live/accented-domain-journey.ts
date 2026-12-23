import {expect} from '@playwright/test';
import {consentEvidence} from '../move-in/support';
import {event, type eventSigner} from './sendgrid-events';
import {approve, availableTransport, draftCampaign, json, signedPost, type Installation} from './harness';
import type {providerEdge} from './edge';

/** A list may write a domain with its accents. Mail carries it as xn--, and what the provider reports finds the same reader. */
export async function accentedDomainJourney(site: Installation, edge: Awaited<ReturnType<typeof providerEdge>>, signer: ReturnType<typeof eventSigner>, cookie: string) {
  const held = 'reader@b\u00fccher.example', mailed = 'reader@xn--bcher-kva.example';
  const {now} = await site.control('/_golive/clock'), confirmed = new Date(now - 86_400_000).toISOString();
  const post = async (path: string, body: object) => json(await site.call(path, {method: 'POST', cookie, body}), 200);
  const {fingerprint} = await post('/api/audience/import-preview', {consent: consentEvidence,
    files: [{name: 'accents.csv', preset: 'csv-subscribed', csv: `email,OPTIN_TIME,CONFIRM_TIME\n${held},${confirmed},${confirmed}`}]});
  let {job} = await post('/api/audience/imports', {fingerprint});
  while (['queued', 'applying'].includes(job.state)) ({job} = await post(`/api/audience/imports/${job.id}/resume`, {}));
  expect(job.state).toBe('completed');
  await availableTransport(site);
  await site.control('/_golive/sender-evidence');
  const campaign = await draftCampaign(site, cookie, 'Accented domain', [held], new Date(now - 1000));
  await approve(site, cookie, campaign);
  const state = async () => (await site.rows(`SELECT destination,transport_disposition AS state,last_error_code AS error FROM recipient_steps WHERE revision_id='${campaign.revisionId}'`))[0];
  await expect.poll(async () => (await state())?.state, {timeout: 60000}).not.toBe('queued');
  expect(await state()).toEqual({destination: held, state: 'accepted', error: null});
  const [send] = edge.sends.filter(item => item.to === mailed);
  expect(edge.sends.filter(item => item.to === held)).toEqual([]);
  const report = async (kind: string, extra = {}) => {
    const at = (await site.control('/_golive/clock')).now;
    const raw = Buffer.from(JSON.stringify([event(kind, mailed, at, send.messageId, send.body.personalizations[0].custom_args, extra)]));
    expect(await signedPost(site, '/webhooks/mail/sendgrid', raw, signer.headers(raw, String(Math.floor(at / 1000))))).toBe(204);
  };
  await report('delivered');
  await expect.poll(async () => (await state()).state, {timeout: 60000}).toBe('delivered');
  await report('spamreport');
  await expect.poll(() => site.rows(`SELECT email_status AS status FROM contacts WHERE email='${held}'`), {timeout: 60000}).toEqual([{status: 'suppressed'}]);
  expect(await site.rows(`SELECT email FROM contact_email_addresses WHERE email LIKE '%cher%'`)).toEqual([{email: held}]);
}
