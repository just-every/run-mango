import {expect, type Page} from '@playwright/test';
import {providerEdge} from '../go-live/edge';
import {approve, confirmedContact, dispatch, draftCampaign, installation, json, sender} from '../go-live/harness';
import {eventSigner} from '../go-live/sendgrid-events';
import {localSessionCookieName} from '../support/local-session';
import {openPage, reloadPage} from '../support/navigation';

export async function staticCouponJourney(page: Page) {
  const rulesUrl = 'https://shop.example.test/promo-rules';
  const edge = await providerEdge({links: {[rulesUrl]: {status: 200}}});
  try {
    const site = await installation(edge, eventSigner(), {reuseEmptySchema: true});
    try {
      const cookie = await site.open();
      await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
      await json(await site.call('/api/settings/link-hosts', {method: 'PUT', cookie, body: {hosts: 'shop.example.test'}}), 200);
      await site.control('/_golive/sender-evidence');
      const email = 'coupon-reader@example.test';
      await confirmedContact(site, edge, cookie, email, 'Coupon reader');
      const clock = await site.control('/_golive/clock', {hold: true});
      const due = new Date(clock.now + 3600000);
      const draft = await draftCampaign(site, cookie, 'Garden coupon', [email], due);
      const campaignUrl = `/api/campaigns/${draft.campaignId}`;
      const read = async () => (await json(await site.call(campaignUrl, {cookie}), 200)).revision;

      const name = localSessionCookieName(site.runtime.url);
      await page.context().addCookies([{name, value: cookie.slice(name.length + 1), url: site.runtime.url}]);
      await openPage(page, `${site.runtime.url}/app/campaigns/${draft.campaignId}/review`);
      const builder = page.getByRole('button', {name: 'Block builder', exact: true});
      const code = 'Garden&Seed-25';
      const discount = '25% off seeds & tools';
      const expiry = '7 December 2027 at 5 pm AEST';
      const terms = `One use per customer & order.\n\n\n  Only on seed packs < 2 kg.\nFull terms: href="${rulesUrl}"`;
      const fields = [['Promo code', code], ['Discount', discount], ['Expiry', expiry], ['Usage terms', terms]];
      const field = (label: string) => page.getByRole('textbox', {name: label, exact: true});
      const save = async () => {
        await page.getByRole('button', {name: 'Save full draft', exact: true}).click();
        await expect(page.getByRole('status').filter({hasText: 'Draft saved.'})).toBeVisible();
      };
      const attemptApproval = (idempotencyKey: string) => site.call(`${campaignUrl}/approve`, {
        method: 'POST', cookie, body: {revisionId: draft.revisionId, idempotencyKey},
      });

      await builder.click();
      await page.getByRole('combobox', {name: 'Block kind', exact: true}).selectOption('coupon');
      await page.getByRole('button', {name: 'Add block', exact: true}).click();
      for (const [label, value] of fields.slice(0, -1)) await field(label).fill(value);
      await save();
      expect((await attemptApproval('incomplete-coupon')).status).toBe(409);
      const incomplete = await json(await site.call(`${campaignUrl}/checks`, {
        method: 'POST', cookie, body: {revisionId: draft.revisionId},
      }), 200);
      expect(incomplete.blockers).toContainEqual(expect.objectContaining({kind: 'message.content'}));
      await field('Usage terms').fill(terms);
      await page.getByText('Add a link to the message', {exact: true}).click();
      await field('Link text').fill('Full promotion rules');
      await field('Link URL').fill(rulesUrl);
      await page.getByRole('button', {name: 'Insert link', exact: true}).click();
      await save();
      const saved = await read();

      await reloadPage(page);
      await builder.click();
      await page.getByRole('button', {name: /^Block \d+: coupon$/}).click();
      for (const [label, value] of fields) await expect(field(label)).toHaveValue(value);
      await page.getByRole('button', {name: 'HTML mode', exact: true}).click();
      await builder.click();
      await save();
      expect((await read()).emailBody).toBe(saved.emailBody);

      await approve(site, cookie, draft);
      expect((await read()).emailBody).toBe(saved.emailBody);
      await site.control('/_golive/clock', {advanceMs: 3600001});
      const recipients = await dispatch(site, draft.campaignId, due);
      expect(recipients).toMatchObject([{email, transport_disposition: 'accepted'}]);
      const sent = edge.sends.filter(send => send.body.headers?.['List-Unsubscribe']);
      expect(sent).toHaveLength(1);
      const [{body}] = sent;
      const part = (type: string): string => body.content.find((part: {type: string}) => part.type === type).value;
      expect(part('text/plain')).toContain(`Promo code: ${code}\nDiscount: ${discount}\nExpiry: ${expiry}\nUsage terms: ${terms}\n`);
      await page.setContent(part('text/html'));
      const rulesLink = await page.getByRole('link', {name: 'Full promotion rules'}).getAttribute('href');
      expect(rulesLink).toBeTruthy();
      expect(rulesLink).not.toBe(rulesUrl);
      const coupon = page.locator('p').filter({hasText: 'Promo code:'}).locator('..');
      const rows = coupon.locator('p');
      const expected = fields.map(([label, value]) => `${label}: ${value}`);
      await expect(coupon).toBeVisible();
      await expect(rows).toHaveText(expected, {useInnerText: true});
      const lines = await rows.evaluateAll(rows => rows.map(row => {
        for (const lineBreak of row.querySelectorAll('br')) lineBreak.replaceWith('\n');
        return row.textContent;
      }));
      expect(lines).toEqual(expected);
    } finally {
      await site.runtime.close();
    }
  } finally {
    await edge.close();
  }
}
