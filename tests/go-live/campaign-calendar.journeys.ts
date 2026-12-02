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
    const originalDeadline = new Date(originalDue.getTime() + 2 * 3600_000);
    const laterDue = new Date(originalDue.getTime() + 2 * 86400_000);
    await json(await site.call(`/api/campaign-revisions/${scheduled.revisionId}`, { method: 'PATCH', cookie, body: {
      steps: [originalDue, laterDue].map(due => ({
        channel: 'email', timezone: 'Pacific/Auckland', scheduledAt: due.toISOString(),
        sendByAt: new Date(due.getTime() + 2 * 3600_000).toISOString(), whyThisTime: 'Owner chose this time',
      })),
    } }), 200);
    const block = await json(await site.call('/api/reusable-email-blocks', { method: 'POST', cookie, body: {
      name: 'Calendar footer', block: { html: '<p>See you at the market.</p>' },
    } }), 201);
    const blockPath = `/api/reusable-email-blocks/${block.id}`;
    await json(await site.call(`${blockPath}/place`, { method: 'POST', cookie, body: {
      version: block.version, target: { kind: 'campaign', id: scheduled.revisionId },
    } }), 200);
    await approve(site, cookie, scheduled);

    const path = `/app/campaigns?view=week&date=${newsletterDay}`;
    const api = `/api/campaigns/calendar?view=week&date=${newsletterDay}`;
    expect((await site.call(api)).status).toBe(401);
    expect((await site.call('/api/campaigns/calendar?view=week&date=2027-02-30', { cookie })).status).toBe(400);
    const analyst = await site.open('calendar-analyst@example.test', 'calendar-analyst');
    const support = await site.open('calendar-support@example.test', 'calendar-support');
    await json(await site.call('/api/operators/calendar-analyst/role', { method: 'PUT', cookie, body: { role: 'analyst' } }), 200);
    await json(await site.call('/api/operators/calendar-support/role', { method: 'PUT', cookie, body: { role: 'support' } }), 200);
    expect((await json(await site.call(api, { cookie: analyst }), 200)).steps).toContainEqual(
      expect.objectContaining({ campaignId: scheduled.campaignId, state: 'scheduled' }));
    expect((await site.call(api, { cookie: support })).status).toBe(403);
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
    const scheduleMove = {
      revisionId: scheduled.revisionId, stepId: approvedBefore.steps[0].id, localScheduledAt: `${movedDay}T09:30`,
    };
    const moveStep = (body: typeof scheduleMove) => site.call(`${detail}/edit-schedule`, { method: 'POST', cookie, body });
    expect((await site.call(`${detail}/edit-schedule`, { method: 'POST', cookie: analyst, body: scheduleMove })).status).toBe(403);
    expect(await json(await moveStep({ ...scheduleMove, revisionId: sent.revisionId }), 409)).toMatchObject({ error: 'schedule_changed' });
    const response = page.waitForResponse(result => new URL(result.url()).pathname === `${detail}/edit-schedule`);
    await scheduledCard.dragTo(day(movedDay).getByRole('heading'));
    expect((await response).status()).toBe(201);
    await expect(page).toHaveURL(new RegExp(`/app/campaigns/${scheduled.campaignId}/review$`));

    expect(await json(await moveStep(scheduleMove), 409)).toMatchObject({ error: 'replacement_draft_exists' });
    const draft = await json(await site.call(`${detail}/review`, { cookie }), 200);
    expect(draft.revision).toMatchObject({ state: 'draft', approvedAt: null, contentDigest: null,
      emailBody: approvedBefore.revision.emailBody, inclusionRuleJson: approvedBefore.revision.inclusionRuleJson });
    expect(await site.rows(`SELECT last_editor_operator_id FROM campaign_revisions WHERE id='${draft.revision.id}'`))
      .toEqual([{last_editor_operator_id:'go-live-owner'}]);
    expect(draft.revision.id).not.toBe(scheduled.revisionId);
    expect(draft.steps).toEqual([
      expect.objectContaining({ scheduledAt: movedDue.toISOString(), timezone: 'Australia/Brisbane',
        sendByAt: new Date(originalDeadline.getTime() + 86400_000).toISOString() }),
      expect.objectContaining({ scheduledAt: laterDue.toISOString(), timezone: 'Pacific/Auckland' }),
    ]);
    const editBody = () => site.call(`/api/campaign-revisions/${draft.revision.id}`, {
      method: 'PATCH', cookie, body: { emailBody: '<p>An independent letter with no linked footer.</p>' },
    });
    expect((await editBody()).status).toBe(400);
    const approvedAfter = await json(await site.call(detail, { cookie }), 200);
    expect(approvedAfter.campaign).toMatchObject({ state: 'scheduled', activeRevisionId: scheduled.revisionId });
    expect(approvedAfter.revision).toEqual(approvedBefore.revision);
    expect(approvedAfter.steps).toEqual(approvedBefore.steps);
    expect(approvedAfter.steps[0].scheduledAt).toBe(originalDue.toISOString());

    await openPage(page, site.runtime.url + path);
    await expect(scheduledCard).toBeVisible();
    await expect(day(movedDay).getByRole('link', { name: 'Calendar upcoming issue' })).toHaveCount(0);
    await page.setViewportSize({ width: 390, height: 900 });
    await scheduledCard.getByRole('button', { name: 'Reschedule' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel(/New send time/).fill(`${movedDay}T10:00`);
    await dialog.getByRole('button', { name: 'Open replacement draft' }).click();
    await dialog.getByRole('link', { name: 'Open replacement draft' }).click();
    await expect(page).toHaveURL(new RegExp(`/app/campaigns/${scheduled.campaignId}/review$`));
    expect((await json(await site.call(`${detail}/review`, { cookie }), 200)).revision.id).toBe(draft.revision.id);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
