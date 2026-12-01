import { expect, test } from '@playwright/test';
import { openPage } from '../support/navigation';
import { providerEdge } from './edge';
import { eventSigner } from './sendgrid-events';
import { approve, availableTransport, confirmedContact, dispatch, draftCampaign, installation, json, sender } from './harness';

test.use({ timezoneId: 'America/Los_Angeles' });

test('[CAMP-015] calendar shows newsletter-local sends and a move opens an unapproved replacement', async ({ page }) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const clock = await site.control('/_golive/clock');
    const wednesday = new Date(clock.now);
    wednesday.setUTCDate(wednesday.getUTCDate() + (3 - wednesday.getUTCDay() + 7) % 7);
    wednesday.setUTCHours(20, 0, 0, 0);
    if (wednesday.getTime() - clock.now < 60_000) wednesday.setUTCDate(wednesday.getUTCDate() + 7);
    await site.control('/_golive/clock', { advanceMs: wednesday.getTime() - clock.now });
    const cookie = await site.open();

    await json(await site.call('/api/settings/sender', { method: 'PUT', cookie, body: sender }), 200);
    await availableTransport(site);
    await site.control('/_golive/sender-evidence');
    const email = 'calendar-reader@example.test';
    await confirmedContact(site, edge, cookie, email, 'Calendar reader');
    const upcomingEmail = 'calendar-upcoming@example.test';
    await confirmedContact(site, edge, cookie, upcomingEmail, 'Upcoming reader');

    const sentDue = new Date(wednesday.getTime() + 2 * 3600_000);
    const originalDue = new Date(wednesday.getTime() + 3.5 * 3600_000);
    const movedDue = new Date(originalDue.getTime() + 86400_000);
    const utcDay = originalDue.toISOString().slice(0, 10);
    const newsletterDay = movedDue.toISOString().slice(0, 10);
    const movedDay = new Date(movedDue.getTime() + 86400_000).toISOString().slice(0, 10);
    const sent = await draftCampaign(site, cookie, 'Calendar sent issue', [email], sentDue);
    await approve(site, cookie, sent);
    const beforeSend = await site.control('/_golive/clock');
    await site.control('/_golive/clock', { advanceMs: sentDue.getTime() - beforeSend.now + 1000 });
    expect((await dispatch(site, sent.campaignId, sentDue)).map(row => row.transport_disposition)).toEqual(['accepted']);
    const scheduled = await draftCampaign(site, cookie, 'Calendar upcoming issue', [upcomingEmail], originalDue);
    await approve(site, cookie, scheduled);

    const path = `/app/campaigns?view=week&date=${newsletterDay}`;
    const api = `/api/campaigns/calendar?view=week&date=${newsletterDay}`;
    expect((await site.call(api)).status).toBe(401);
    await page.context().addCookies([{ name: cookie.split('=')[0], value: cookie.split('=')[1], url: site.runtime.url }]);
    await openPage(page, site.runtime.url + path);
    const day = (date: string) => page.locator(`section[aria-labelledby="calendar-day-${date}"]`);
    const scheduledCard = day(newsletterDay).getByRole('listitem').filter({ hasText: 'Calendar upcoming issue' });
    const sentCard = day(newsletterDay).getByRole('listitem').filter({ hasText: 'Calendar sent issue' });
    await expect(page.getByRole('button', { name: 'Week', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(scheduledCard.getByText('Scheduled', { exact: true })).toBeVisible();
    await expect(scheduledCard.locator('time')).toHaveAttribute('datetime', originalDue.toISOString());
    await expect(day(utcDay).getByRole('link', { name: 'Calendar upcoming issue' })).toHaveCount(0);
    await expect(sentCard.getByText('Sent', { exact: true })).toBeVisible();
    await expect(sentCard.getByRole('button', { name: 'Reschedule' })).toHaveCount(0);

    await page.getByRole('button', { name: 'Month', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Next month' })).toBeVisible();
    await expect(scheduledCard).toBeVisible();
    await expect(sentCard).toBeVisible();

    await page.setViewportSize({ width: 390, height: 900 });
    await scheduledCard.getByRole('button', { name: 'Reschedule' }).click();
    await expect(page.getByRole('dialog').getByLabel(/New send time/)).toHaveValue(`${newsletterDay}T09:30`);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 1000 });

    const detail = `/api/campaigns/${scheduled.campaignId}`;
    const approvedBefore = await json(await site.call(detail, { cookie }), 200);
    const response = page.waitForResponse(result => new URL(result.url()).pathname === `${detail}/edit-schedule`);
    await scheduledCard.dragTo(day(movedDay).getByRole('heading'));
    expect((await response).status()).toBe(201);
    await expect(page).toHaveURL(new RegExp(`/app/campaigns/${scheduled.campaignId}/review$`));

    const draft = await json(await site.call(`${detail}/review`, { cookie }), 200);
    expect(draft.revision).toMatchObject({ state: 'draft', approvedAt: null });
    expect(draft.revision.id).not.toBe(scheduled.revisionId);
    expect(draft.steps).toEqual([expect.objectContaining({ scheduledAt: movedDue.toISOString(),
      sendByAt: new Date(movedDue.getTime() + 2 * 3600_000).toISOString() })]);
    const approvedAfter = await json(await site.call(detail, { cookie }), 200);
    expect(approvedAfter.campaign).toMatchObject({ state: 'scheduled', activeRevisionId: scheduled.revisionId });
    expect(approvedAfter.revision).toEqual(approvedBefore.revision);
    expect(approvedAfter.steps).toEqual(approvedBefore.steps);
    expect(approvedAfter.steps[0].scheduledAt).toBe(originalDue.toISOString());

    await openPage(page, site.runtime.url + path);
    await expect(scheduledCard).toBeVisible();
    await expect(day(movedDay).getByRole('link', { name: 'Calendar upcoming issue' })).toHaveCount(0);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
