import { expect, test } from '@playwright/test';
import { archiveRecords, stageArchive, transferRequest } from '../portability/flows';
import { openPage, reloadPage } from '../support/navigation';
import { providerEdge } from './edge';
import { approve, confirmedContact, draftCampaign, installation, json, sender, type Installation } from './harness';
import { eventSigner } from './sendgrid-events';

const day = 86_400_000;
const zone = 'America/New_York';
const iso = (instant: number) => new Date(instant).toISOString();
const local = (instant: number) => iso(instant).slice(0, 16);
test.use({ actionTimeout: 20_000 });

async function moveClock(site: Installation, at: number) {
  const { now } = await site.control('/_golive/clock');
  await site.control('/_golive/clock', { advanceMs: at - now, hold: true });
}

async function tick(site: Installation, at: number) {
  await moveClock(site, at);
  await site.control('/_golive/cron', { scheduledTime: at });
}

function localTransfer(site: Installation, cookie: string) {
  return { cookie, call: (path: string, init: Parameters<Installation['call']>[1] = {}) =>
    site.call(path, { ...init, headers: { ...init.headers, Origin: site.runtime.url } }) };
}

test('[CAMP-017] recurring newsletters keep their local send time and require a fresh approval', async ({ page }) => {
  const edge = await providerEdge(), signer = eventSigner();
  let site: Installation | undefined, restored: Installation | undefined;
  try {
    const sourceSite = site = await installation(edge, signer);
    const clock = await site.control('/_golive/clock');
    const year = new Date(clock.now).getUTCFullYear() + 1;
    const marchFirst = new Date(Date.UTC(year, 2, 1));
    const secondSunday = 8 + (7 - marchFirst.getUTCDay()) % 7;
    const saturday = Date.UTC(year, 2, secondSunday - 1);
    const springSunday = saturday + day;
    const firstSend = saturday + 14 * 3_600_000; // 09:00 EST
    const secondSend = springSunday + 13 * 3_600_000; // 09:00 EDT
    await moveClock(site, firstSend - day - 120_000);
    let cookie = await site.open();
    await json(await site.call('/api/settings/sender', { method: 'PUT', cookie, body: sender }), 200);
    await site.control('/_golive/sender-evidence');
    await moveClock(site, firstSend - day - 60_000);
    const email = 'recurrence-reader@example.test';
    await confirmedContact(site, edge, cookie, email, 'Newsletter reader');
    const source = await draftCampaign(site, cookie, 'Garden newsletter', [email], new Date(firstSend));
    const policy = { enabled: false, windowDays: 90, includeOpenOnly: false };
    await json(await site.call(`/api/campaigns/${source.campaignId}/dormancy`, {
      method: 'PUT', cookie, body: { revisionId: source.revisionId, policy },
    }), 200);
    const recurrencePath = `/api/campaigns/${source.campaignId}/recurrence`;
    const status = async () => json(await sourceSite.call(recurrencePath, { cookie }), 200);
    const detail = async (id: string) => json(await sourceSite.call(`/api/campaigns/${id}`, { cookie }), 200);
    const newsletterSends = () => edge.sends.filter(send => send.to === email && send.body.headers?.['List-Unsubscribe']);
    expect((await site.call(recurrencePath)).status).toBe(401);

    const [name, value] = cookie.split('=');
    await page.context().addCookies([{ name, value, url: site.runtime.url }]);
    await openPage(page, `${site.runtime.url}/app/campaigns/${source.campaignId}/review`);
    await page.getByRole('button', { name: 'Recurring drafts', exact: true }).click();
    await page.getByRole('combobox', { name: 'Cadence', exact: true }).selectOption('daily');
    await page.getByRole('combobox', { name: 'Time zone for these drafts', exact: true }).selectOption(zone);
    await page.getByLabel('First planned send').fill(local(springSunday + 2.5 * 3_600_000));
    await page.getByRole('button', { name: 'Start recurring drafts' }).click();
    await expect(page.getByText(/does not exist in America\/New_York/)).toBeVisible();
    await page.getByLabel('First planned send').fill(local(saturday + 9 * 3_600_000));
    await page.getByRole('button', { name: 'Start recurring drafts' }).click();
    await expect(page.getByText('Recurrence saved.')).toBeVisible();
    expect((await status()).schedule).toMatchObject({ cadence: 'daily', timezone: zone, nextSendAt: iso(firstSend), prepareAt: iso(firstSend - day) });
    // The owner then moves the newsletter to another zone. The page says this schedule stays, and the drafts below prove it.
    const reviewUrl = page.url();
    await openPage(page, `${site.runtime.url}/app/settings`);
    await page.getByRole('combobox', { name: 'Newsletter time zone (required)', exact: true }).selectOption('Europe/Dublin');
    await page.getByRole('button', { name: 'Save newsletter time zone', exact: true }).click();
    await expect(page.getByText(/is now Europe\/Dublin.*No letter is scheduled.*1 draft with a proposed time keeps.*1 recurring schedule keeps its own time zone/)).toBeVisible();
    await expect(page.getByText(/Only for you, in this browser\. The newsletter time zone is Europe\/Dublin\./)).toBeVisible();
    await openPage(page, reviewUrl);
    await tick(site, firstSend - day - 1);
    expect((await status()).latestDraft).toBeNull();
    await tick(site, firstSend - day);
    const firstId = (await status()).latestDraft.campaignId;
    const original = await detail(source.campaignId);
    const first = await detail(firstId);
    expect(first.campaign.state).toBe('draft');
    expect(first.revision).toMatchObject({ state: 'draft', emailSubject: original.revision.emailSubject,
      inclusionRuleJson: original.revision.inclusionRuleJson, emailBody: original.revision.emailBody });
    expect(JSON.parse(first.revision.dormancyPolicyJson)).toEqual(policy);
    expect(first.steps).toEqual([expect.objectContaining({ timezone: zone, scheduledAt: iso(firstSend), sendByAt: iso(firstSend + 2 * 3_600_000) })]);
    await site.control('/_golive/cron', { scheduledTime: firstSend - day });
    expect((await status()).latestDraft.campaignId).toBe(firstId);
    expect(await site.count('campaigns')).toBe(2);
    await reloadPage(page);
    await page.getByRole('button', { name: 'Recurring drafts', exact: true }).click();
    await expect(page.getByRole('link', { name: 'Review latest recurring draft' })).toHaveAttribute('href', `/app/campaigns/${firstId}/review`);

    const subject = 'A fresh saved edition';
    // The list has grown, so the owner gives the letter 26 hours to send. Later drafts get them too, and the page says so at once.
    await page.getByLabel('Email subject', { exact: true }).fill(subject);
    await page.getByLabel('Local send-by date and time', { exact: true }).fill(local(firstSend + 36 * 3_600_000)); // 26 hours, in Brisbane
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect(page.getByText(/^Next planned send Mar \d+, \d+, 9:00 AM \(America\/New_York\)\. Its draft gets the send-by time Mar \d+, \d+, 11:00 AM\./)).toBeVisible();
    await moveClock(site, secondSend - day);
    await Promise.all([0, 1].map(() => sourceSite.control('/_golive/cron', { scheduledTime: secondSend - day })));
    const secondId = (await status()).latestDraft.campaignId;
    const second = await detail(secondId);
    expect(secondId).not.toBe(firstId);
    expect(second.revision).toMatchObject({ emailSubject: subject, state: 'draft' });
    expect(second.steps).toEqual([expect.objectContaining({ timezone: zone, scheduledAt: iso(secondSend), sendByAt: iso(secondSend + 26 * 3_600_000) })]);
    expect(await site.count('campaigns')).toBe(3);

    // The inbox diagnostic used for consent will have expired by the first send.
    await site.control('/_golive/sender-evidence');
    await tick(site, firstSend);
    expect(await site.count('recipient_steps')).toBe(0);
    expect((await site.control('/_golive/emissions')).filter(({ command }) => command.kind === 'campaign.dispatch')).toEqual([]);
    expect(newsletterSends()).toHaveLength(0);
    cookie = await site.open();
    expect((await approve(site, cookie, { campaignId: firstId, revisionId: first.revision.id })).status).toBe('scheduled');
    await expect.poll(() => newsletterSends().length, { timeout: 30_000 }).toBe(1);
    expect(newsletterSends()[0].body.subject).toBe(first.revision.emailSubject);
    await json(await site.call(recurrencePath, { method: 'DELETE', cookie }), 200);
    await tick(site, secondSend);
    cookie = await site.open();
    expect((await detail(secondId)).campaign.state).toBe('draft');
    expect(newsletterSends()).toHaveLength(1);
    await site.control('/_golive/cron', { scheduledTime: secondSend });
    expect(await site.count('campaigns')).toBe(3);

    const configure = async (cadence: 'daily' | 'weekly' | 'monthly', firstLocalSend: string) => json(await sourceSite.call(recurrencePath, {
      method: 'PUT', cookie, body: { cadence, timezone: zone, firstLocalSend },
    }), 200);
    const nextSunday = springSunday + 7 * day;
    const weeklySend = nextSunday + 13 * 3_600_000;
    const weekly = await configure('weekly', local(nextSunday + 9 * 3_600_000));
    expect(weekly.schedule.nextSendAt).toBe(iso(weeklySend));
    await tick(site, weeklySend - day);
    cookie = await site.open();
    expect((await status()).schedule.nextSendAt).toBe(iso(weeklySend + 7 * day));

    const monthEnd = Date.UTC(year + 1, 0, 31, 9);
    const monthly = await configure('monthly', local(monthEnd));
    await tick(site, Date.parse(monthly.schedule.prepareAt));
    cookie = await site.open();
    const february = Date.UTC(year + 1, 2, 0, 14);
    expect((await status()).schedule.nextSendAt).toBe(iso(february));
    await tick(site, february - day);
    cookie = await site.open();
    expect((await status()).schedule.nextSendAt).toBe(iso(Date.UTC(year + 1, 2, 31, 13)));

    const beforeOutage = await site.count('campaigns');
    const september = Date.UTC(year + 1, 8, 30, 13);
    await tick(site, september - 3_600_000);
    cookie = await site.open();
    expect((await status()).latestDraft.sendAt).toBe(iso(september));
    expect(await site.count('campaigns')).toBe(beforeOutage + 1);

    const novemberFirst = Date.UTC(year + 1, 10, 1);
    const fallSunday = novemberFirst + (7 - new Date(novemberFirst).getUTCDay()) % 7 * day;
    const fallSend = fallSunday + 5.5 * 3_600_000; // the first 01:30, on EDT
    // A letter without a send time gives its drafts the usual end of the day, or the next day's when the send time is late.
    await json(await site.call(`/api/campaign-revisions/${source.revisionId}`, { method: 'PATCH', cookie, body: { steps: [] } }), 200);
    const late = await configure('daily', local(fallSunday - 2 * day + 22.5 * 3_600_000));
    expect(late.schedule.nextSendByAt).toBe(iso(fallSunday + 4 * 3_600_000 - 60_000)); // 23:59 EDT on Saturday
    const fallSchedule = await configure('daily', local(fallSunday - day + 1.5 * 3_600_000));
    await tick(site, Date.parse(fallSchedule.schedule.prepareAt));
    await tick(site, fallSend - day);
    cookie = await site.open();
    const fallId = (await status()).latestDraft.campaignId;
    const fall = await detail(fallId);
    expect(fall.steps).toEqual([expect.objectContaining({ timezone: zone, scheduledAt: iso(fallSend), sendByAt: iso(fallSunday + 29 * 3_600_000 - 60_000) })]); // 23:59 EST
    const [fallCookieName, fallCookieValue] = cookie.split('=');
    await page.context().addCookies([{ name: fallCookieName, value: fallCookieValue, url: site.runtime.url }]);
    await openPage(page, `${site.runtime.url}/app/campaigns/${fallId}/review`);
    await page.getByLabel('Email subject', { exact: true }).fill('The autumn edition');
    await page.getByRole('button', { name: 'Save changes' }).first().click();
    await expect.poll(async () => (await detail(fallId)).revision.emailSubject).toBe('The autumn edition');
    expect((await detail(fallId)).steps[0].scheduledAt).toBe(iso(fallSend));

    const records = await archiveRecords(localTransfer(site, cookie));
    restored = await installation(edge, signer, { token: site.runtime.token, restore: true });
    const restoreCookie = await restored.open('restored@example.test', 'restored-owner');
    const recurrenceTables = ['campaign_recurrences', 'campaign_recurrence_drafts'];
    for (const table of recurrenceTables) expect(await restored.count(table)).toBe(0);
    expect((await transferRequest(localTransfer(restored, cookie), 'imports', undefined, 'GET')).status).toBe(401);
    const restore = localTransfer(restored, restoreCookie);
    const id = await stageArchive(restore, records);
    const { contentHash, archiveHash } = records.at(-1);
    await json(await transferRequest(restore, `imports/${id}/finalize`, { contentHash, archiveHash }), 200);
    for (const table of recurrenceTables) {
      const query = `SELECT * FROM ${table} ORDER BY 1, 2`;
      expect(await restored.rows(query)).toEqual(await site.rows(query));
    }
    const newsletterZone = `SELECT * FROM bs_overrides WHERE field='timezone'`;
    expect(await restored.rows(newsletterZone)).toEqual(await site.rows(newsletterZone));
    await tick(restored, Date.parse((await status()).schedule.prepareAt));
    expect(await restored.count('campaigns')).toBe(await site.count('campaigns'));
  } finally {
    await restored?.runtime.close();
    await site?.runtime.close();
    await edge.close();
  }
});
