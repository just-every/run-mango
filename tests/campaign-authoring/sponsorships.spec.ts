import { expect, test } from '@playwright/test';
import { localSessionCookieName } from '../support/local-session';
import { openPage } from '../support/navigation';
import { authoringRuntime } from './browser-runtime.mjs';

test('[PUB-004] books an available newsletter issue and opens its saved sponsor block', async ({ page, request }) => {
  test.setTimeout(180_000);
  const runtime = await authoringRuntime({ suite: 'newsletter-sponsorships' });
  try {
    const opened = await request.post(runtime.url + '/_authoring/open', { headers: { 'X-Test-Token': runtime.token } });
    expect(opened.ok()).toBe(true);
    const { token } = await opened.json();
    await page.context().addCookies([{ name: localSessionCookieName(runtime.url), value: token, url: runtime.url, httpOnly: true }]);
    const headers = { Origin: runtime.url };
    const api = page.request;
    const create = async (name: string, emailBody: string) => {
      const response = await api.post(runtime.url + '/api/campaigns', { headers, data: {} });
      expect(response.status(), await response.text()).toBe(201);
      const draft = await response.json() as { campaignId: string; revisionId: string };
      const saved = await api.patch(`${runtime.url}/api/campaign-revisions/${draft.revisionId}`, { headers, data: { name, emailBody } });
      expect(saved.ok(), await saved.text()).toBe(true);
      return draft;
    };
    const destinationUrl = 'https://sponsor.example.test/studio?from=letter&offer=wood';
    const sponsorName = 'Oak & Ash';
    const issue = await create('December studio letter', '<p>News from the studio.</p>');
    const other = await create('January studio letter', '<p>What we are making next.</p>');
    const slotsPath = runtime.url + '/api/sponsorship-slots';

    expect((await request.get(slotsPath)).status()).toBe(401);
    await openPage(page, runtime.url + '/app/campaigns');
    await page.getByLabel('Available issue').selectOption(issue.revisionId);
    await page.getByLabel('Sponsor name').fill(sponsorName);
    await page.getByLabel('Sponsor link').fill(destinationUrl);
    await page.getByRole('button', { name: 'Book sponsor slot' }).click();
    await expect(page).toHaveURL(`${runtime.url}/app/campaigns/${issue.campaignId}/review`);
    const editor = page.getByRole('textbox', { name: 'Email body', exact: true });
    await expect(editor).toContainText('News from the studio.');
    await expect(editor).toContainText(`Sponsored by ${sponsorName}`);
    await expect(editor.getByRole('link', { name: `Visit ${sponsorName}` })).toHaveAttribute('href', destinationUrl);

    const duplicate = await api.post(slotsPath, { headers, data: { revisionId: issue.revisionId, sponsorName: 'Other sponsor', destinationUrl } });
    expect(duplicate.status()).toBe(409);
    expect(await duplicate.json()).toMatchObject({ error: 'slot_booked' });
    expect((await (await api.get(slotsPath)).json()).slots.map((slot: {revisionId: string}) => slot.revisionId)).toEqual([other.revisionId]);
    const review = await (await api.get(`${runtime.url}/api/campaigns/${issue.campaignId}/review`)).json();
    expect(review.revision).toMatchObject({ state: 'draft', trackingEnabled: true });
    expect(review.revision.emailText).toContain(destinationUrl);
    expect(review.revision.emailText).not.toContain('Other sponsor');
  } finally {
    await runtime.close();
  }
});
