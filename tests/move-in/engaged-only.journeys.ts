import {expect, test} from '@playwright/test';
import {engagementWindowDays} from '../../src/core/features/audience/dormancy-policy';
import {providerEdge} from '../go-live/edge';
import {approve, dispatch, draftCampaign, json, sender} from '../go-live/harness';
import {eventSigner} from '../go-live/sendgrid-events';
import {openPage} from '../support/navigation';
import {accountExport} from './archive';
import {consentEvidence, importArchive, installation, testAttestation} from './support';

test('[CONT-020][AUD-008] campaign review and handoff use recorded engagement without changing consent', async ({page}) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    const {now} = await site.control('/_golive/clock', {hold: true});
    const hour = 3_600_000;
    const day = 24 * hour;
    const ago = (days: number, hours = 0) => new Date(now - days * day - hours * hour).toISOString();
    const due = new Date(now + 2 * hour);
    const [clicker, aging, openOnly, dormant, noHistory, recentOrder, staleOrder, sourceClick] = [
      'clicker@example.test', 'aging@example.test', 'open-only@example.test', 'dormant@example.test', 'no-history@example.test',
      'recent-order@example.test', 'stale-order@example.test', 'source-click@example.test',
    ];
    const archiveEmails = [clicker, aging, openOnly, dormant, noHistory, staleOrder];
    const sourceEmails = [recentOrder, staleOrder, sourceClick];
    const emails = [...new Set([...archiveEmails, ...sourceEmails])];
    const archive = await accountExport('path', (name, data) => {
      if (name.startsWith('audiences/') && name.endsWith('/subscribed.csv')) {
        return Buffer.from('Email Address,OPTIN_TIME,CONFIRM_TIME\n'
          + archiveEmails.map(email => {
            const optIn = ago(email === openOnly ? 240 : 500);
            return `${email},${optIn},${optIn}`;
          }).join('\n'));
      }
      if (name.startsWith('audiences/')) return Buffer.from('Email Address\n');
      if (name.includes('granular_activity')) {
        return Buffer.from([
          'campaign_id,email,action,timestamp',
          `c0spring1,${clicker},click,${ago(90)}`,
          `c0spring1,${aging},click,${ago(engagementWindowDays - 1, 23)}`,
          `c0spring1,${openOnly},open,${ago(1)}`,
          `c0winter2,${dormant},click,${ago(400)}`,
        ].join('\n'));
      }
      return data;
    });
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    await site.control('/_golive/sender-evidence');
    await importArchive(site, cookie, archive);
    const sourceFilename = 'source-history.csv';
    const {fingerprint} = await json(await site.call('/api/audience/import-preview', {method: 'POST', cookie, body: {
      files: [{name: sourceFilename, preset: 'klaviyo', csv: 'email,status,consent_timestamp,capture_method\n'
        + sourceEmails.map(email => `${email},subscribed,${ago(500)},signup form`).join('\n')}],
      consent: consentEvidence,
      attestations: [{...testAttestation, nonce: crypto.randomUUID(), sourceKey: `klaviyo:${sourceFilename}`, typedSource: `Klaviyo — ${sourceFilename}`}],
      sourceExtras: {notes: [], templates: [], segments: [], history: [
        {email: recentOrder, kind: 'order', occurredAt: ago(90), data: {orderId: 'recent'}},
        {email: staleOrder, kind: 'order', occurredAt: ago(240), data: {orderId: 'stale'}},
        {email: sourceClick, kind: 'click', occurredAt: ago(90), data: {}},
      ]},
    }}), 200);
    const {job} = await json(await site.call('/api/audience/imports', {method: 'POST', cookie, body: {fingerprint}}), 200);
    expect(job.state).toBe('completed');

    const readContacts = async () => {
      const rows = await site.rows('SELECT id FROM contacts ORDER BY email');
      return Promise.all(rows.map(async ({id}) => {
        const {contact, emails, phones, consent, suppressions} = await json(await site.call(`/api/contacts/${id}`, {cookie}), 200);
        return {contact, emails, phones, consent, suppressions};
      }));
    };
    const before = await readContacts();
    expect(before.map(({contact}) => contact.email).sort()).toEqual([...emails].sort());
    for (const {contact, consent} of before) {
      expect(contact.emailStatus).toBe('subscribed');
      expect(consent).not.toHaveLength(0);
    }

    const campaign = await draftCampaign(site, cookie, 'Engaged garden readers', emails, due);
    const reviewPath = `/api/campaigns/${campaign.campaignId}/review`;
    const checks = () => site.call(`/api/campaigns/${campaign.campaignId}/checks`, {
      method: 'POST', cookie, body: {revisionId: campaign.revisionId},
    }).then(response => json(response, 200));
    expect(await checks()).toMatchObject({
      candidateCount: emails.length, eligibleCount: emails.length - 1, exclusions: [{reason: 'dormant', count: 1}],
    });
    const {revision: previous} = await json(await site.call(reviewPath, {cookie}), 200);

    const [sessionName, sessionValue] = cookie.split('=');
    await page.context().addCookies([{name: sessionName, value: sessionValue, url: site.runtime.url}]);
    const reviewUrl = `${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`;
    await openPage(page, reviewUrl);
    const engagedOnly = page.getByRole('checkbox', {name: 'Engaged only'});
    await expect(engagedOnly).not.toBeChecked();
    await engagedOnly.check();
    const exclusions = page.getByLabel('Saved audience exclusions');
    await expect(exclusions.locator('p').filter({hasText: 'Unengaged'}).locator('strong')).toHaveText('2');
    await expect(exclusions.locator('p').filter({hasText: 'Dormant'}).locator('strong')).toHaveText('1');
    await expect(page.getByLabel('Live audience estimate')).toContainText('unengaged: 2 excluded');
    await openPage(page, reviewUrl);
    await expect(engagedOnly).toBeChecked();
    const review = await json(await site.call(reviewPath, {cookie}), 200);
    expect(review.audience).toMatchObject({eligibleCount: emails.length - 3, noHistoryCount: 1});
    expect(await readContacts()).toEqual(before);

    const stalePolicy = await site.call(`/api/campaigns/${campaign.campaignId}/dormancy`, {method: 'PUT', cookie, body: {
      revisionId: campaign.revisionId, expectedUpdatedAt: previous.updatedAt, policy: JSON.parse(previous.dormancyPolicyJson),
    }});
    expect(stalePolicy.status).toBe(409);
    const staleApproval = await site.call(`/api/campaigns/${campaign.campaignId}/approve`, {method: 'POST', cookie, body: {
      revisionId: campaign.revisionId, expectedUpdatedAt: previous.updatedAt, idempotencyKey: crypto.randomUUID(),
    }});
    expect(staleApproval.status).toBe(409);
    await approve(site, cookie, campaign);
    const {revision, audience} = await json(await site.call(reviewPath, {cookie}), 200);
    expect(JSON.parse(revision.dormancyPolicyJson).engagedOnly).toBe(true);
    expect(JSON.parse(audience.exclusions)).toEqual({dormant: 1, unengaged: 2});

    await site.control('/_golive/clock', {advanceMs: 2 * hour + 1000, hold: false});
    const dispatched = await dispatch(site, campaign.campaignId, due);
    expect(dispatched.map(row => [row.email, row.transport_disposition, row.skip_reason])).toEqual([
      [aging, 'skipped', 'unengaged'],
      [clicker, 'accepted', null],
      [noHistory, 'accepted', null],
      [recentOrder, 'accepted', null],
      [sourceClick, 'accepted', null],
    ]);
    expect(await readContacts()).toEqual(before);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
