import { expect, type Page } from '@playwright/test';
import { providerEdge } from '../go-live/edge';
import { eventSigner } from '../go-live/sendgrid-events';
import { approve, confirmedContact, dispatch, draftCampaign, installation, json, sender } from '../go-live/harness';
import { sourceRuntime } from '../go-live/source-runtime.mjs';
import { openPage } from '../support/navigation';
import { activityAddress, activityCampaign, activityPeople } from './campaign-activity-fixture';

export async function campaignActivityJourney(page: Page) {
  page.setDefaultTimeout(15_000);
  page.setDefaultNavigationTimeout(60_000);
  const edge = await providerEdge();
  try {
    const site = await installation(edge, eventSigner(), {providerKey: 'synthetic-mango-1'});
    try {
      const cookie = await site.open();
      await json(await site.call('/api/settings/sender', {method:'PUT', cookie, body: sender}), 200);
      await site.control('/_golive/sender-evidence');
      for (const person of activityPeople) await confirmedContact(site, edge, cookie, activityAddress(person), person);
      await site.control('/_golive/campaign-activity');
      await page.context().addCookies([{name: cookie.split('=')[0], value: cookie.split('=')[1], url: site.runtime.url}]);

      const field = (label: string) => page.getByLabel(label, {exact: true});
      const button = (name: string) => page.getByRole('button', {name, exact: true});
      const estimate = field('Live audience estimate');
      const listSegments = async () => (await json(await site.call('/api/audience/segments', {cookie}), 200)).segments;
      const saved = async (name: string) => (await listSegments()).find((segment: {name: string}) => segment.name === name);
      const createSegment = async (name: string) => {
        await button('Create segment').click();
        await field('Segment name').fill(name);
      };
      const save = async (name: string, count: number) => {
        await expect(estimate).toContainText(`${count} candidate${count === 1 ? '' : 's'} · ${count} eligible contact${count === 1 ? '' : 's'}`);
        await button('Save segment').click();
        await expect(button(`Edit ${name}`)).toBeVisible();
        return saved(name);
      };
      const named = async (row: number, activity: string) => {
        await field(`Include ${row} field`).selectOption('campaign:activity');
        await field(`Include ${row} campaign`).selectOption(activityCampaign);
        await field(`Include ${row} activity`).selectOption(activity);
      };
      expect((await site.call('/api/audience/campaign-activity')).status).toBe(401);
      const options = await json(await site.call('/api/audience/campaign-activity', {cookie}), 200);
      expect(options.campaigns.map((row: {id: string}) => row.id)).toEqual([6, 5, 4, 3, 2, 1].map(n => `activity-letter-${n}`));
      const other = await sourceRuntime(edge, eventSigner());
      try {
        const otherCookie = await other.open();
        expect(await json(await other.call('/api/audience/campaign-activity', {cookie:otherCookie}), 200)).toEqual({campaigns:[]});
        expect((await json(await other.call(`/api/audience/campaign-activity/${activityCampaign}/links`, {cookie:otherCookie}), 200)).links).toEqual([]);
      } finally {
        await other.close();
      }
      const namedLink = {sourceType:'campaign', field:'activity', comparator:'eq', value:activityCampaign, activity:'clicked-link', linkId:'activity-link-2'};
      const rulesFor = (...predicates: object[]) => JSON.stringify({version:1, operator:'all', predicates});
      const wrongLink = await json(await site.call('/api/audience/segments', {method:'POST', cookie, body:{
        name:'Mismatched link', inclusionRuleJson:rulesFor({...namedLink, value:'activity-letter-5'}), exclusionRulesJson:'[]',
      }}), 400);
      expect(wrongLink.error).toBe('campaign_activity_unavailable');
      await openPage(page, site.runtime.url + '/app/audience');
      await createSegment('Delivered without a click');
      await named(1, 'delivered');
      await button('Add inclusion condition').click();
      await named(2, 'did-not-click');
      const delivered = await save('Delivered without a click', 2);

      await createSegment('Seed catalog clickers');
      await named(1, 'clicked-link');
      await field('Include 1 link').selectOption('activity-link-2');
      const link = await save('Seed catalog clickers', 1);
      await button('Edit Seed catalog clickers').click();
      await expect(field('Include 1 campaign')).toHaveValue(activityCampaign);
      await expect(field('Include 1 link')).toHaveValue('activity-link-2');
      await button('Cancel editing').click();
      const spoofedLink = rulesFor({...namedLink, campaignName:'Another letter', linkLabel:'Garden notes'});
      const updated = await json(await site.call(`/api/audience/segments/${link.id}`, {method:'PUT', cookie, body:{
        name:link.name, inclusionRuleJson:spoofedLink, exclusionRulesJson:'[]',
      }}), 200);
      expect(JSON.parse(updated.segment.inclusionRuleJson).predicates[0]).toMatchObject({campaignName:'Garden letter 6', linkLabel:'2. Seed catalog (revision 1)'});

      await createSegment('No clicks across five');
      await field('Include 1 field').selectOption('campaign:recentActivity');
      await field('Include 1 activity').selectOption('did-not-click');
      await field('Include 1 match campaigns').selectOption('any');
      await expect(estimate).toContainText('6 eligible contacts');
      await field('Include 1 match campaigns').selectOption('all');
      await field('Include 1 number of campaigns').fill('7');
      await expect(estimate).toContainText('0 eligible contacts');
      await field('Include 1 number of campaigns').fill('5');
      const recent = await save('No clicks across five', 2);

      const due = new Date(Date.now() + 3_600_000);
      for (const [segment, expected] of [
        [delivered, ['reader', 'scanner']],
        [link, ['link-two']],
        [recent, ['reader', 'scanner']],
      ] as const) {
        const campaign = await draftCampaign(site, cookie, segment.name, [activityAddress('never-sent')],
          segment === recent ? due : new Date(due.getTime() + 3_600_000));
        if (segment === link) {
          await openPage(page, `${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`);
          await page.getByRole('combobox', {name: 'Saved segment', exact: true}).selectOption(segment.id);
          await button('Copy segment into draft').click();
          await expect(field('Audience conditions summary')).toContainText('Seed catalog');
          await expect(estimate).toContainText('1 eligible contact');
          const [response] = await Promise.all([
            page.waitForResponse(response => response.request().method() === 'PATCH'
              && new URL(response.url()).pathname === `/api/campaign-revisions/${campaign.revisionId}`),
            button('Save full draft').click(),
          ]);
          expect(response.status()).toBe(200);
          await expect(page.getByRole('status').filter({hasText:'Draft saved.'})).toBeVisible();
          await json(await site.call(`/api/campaign-revisions/${campaign.revisionId}`, {
            method:'PATCH', cookie, body:{inclusionRuleJson:spoofedLink},
          }), 200);
          await openPage(page, `${site.runtime.url}/app/campaigns/${campaign.campaignId}/review`);
          await expect(field('Audience conditions summary')).toContainText('Garden letter 6');
          await expect(field('Audience conditions summary')).toContainText('Seed catalog');
        } else {
          await json(await site.call(`/api/campaign-revisions/${campaign.revisionId}`, {
            method: 'PATCH', cookie, body: {inclusionRuleJson: segment.inclusionRuleJson, exclusionRulesJson: segment.exclusionRulesJson},
          }), 200);
        }
        const review = await json(await site.call(`/api/campaigns/${campaign.campaignId}/checks`, {
          method:'POST', cookie, body:{revisionId: campaign.revisionId},
        }), 200);
        expect(review).toMatchObject({candidateCount: expected.length, eligibleCount: expected.length});
        await approve(site, cookie, campaign);
        const recipients = await json(await site.call(`/api/campaigns/${campaign.campaignId}/recipients`, {cookie}), 200);
        expect(recipients.rows.map((row: {destination: string}) => row.destination).sort()).toEqual(expected.map(activityAddress).sort());
        if (segment === recent) {
          const {now} = await site.control('/_golive/clock');
          await site.control('/_golive/clock', {advanceMs: due.getTime() - now + 1000});
          const sent = await dispatch(site, campaign.campaignId, due);
          expect(sent.map(row => [row.email, row.transport_disposition])).toEqual(expected.map(person => [activityAddress(person), 'accepted']));
        }
      }

      const contactId = async (person: Parameters<typeof activityAddress>[0]) =>
        (await json(await site.call(`/api/contacts/search?address=${encodeURIComponent(activityAddress(person))}`, {cookie}), 200)).contacts[0].id;
      const reader = await contactId('reader'), clicker = await contactId('link-two');
      const profile = async () => (await json(await site.call(`/api/contacts/${reader}`, {cookie}), 200)).profile.segments;
      expect(await profile()).toContainEqual({id:delivered.id, name:delivered.name, state:'member'});
      await json(await site.call('/api/contacts/merge', {method:'POST', cookie, body:{survivorContactId:reader, mergedContactId:clicker}}), 200);
      expect(await profile()).toContainEqual({id:link.id, name:link.name, state:'member'});
      expect(await profile()).not.toContainEqual({id:delivered.id, name:delivered.name, state:'member'});

      const {segment: exclusion} = await json(await site.call('/api/audience/segments', {method:'POST', cookie, body:{
        name:'Exclude catalog clickers', inclusionRuleJson:rulesFor({sourceType:'contact', field:'emailStatus', comparator:'eq', value:'subscribed'}),
        exclusionRulesJson:JSON.stringify([{version:1, reason:'catalog-click', predicate:namedLink}]),
      }}), 201);
      await site.runtime.sql("DELETE FROM campaign_revision_links WHERE id='activity-link-2' RETURNING id");
      expect(await profile()).toContainEqual({id:exclusion.id, name:exclusion.name, state:'unavailable'});
    } finally {
      await site.runtime.close();
    }
  } finally {
    await edge.close();
  }
}
