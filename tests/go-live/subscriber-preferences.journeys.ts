import { expect, test } from '@playwright/test';
import { approve, confirmedContact, consent, dispatch, draftCampaign, installation, json, sender } from './harness';
import { providerEdge } from './edge';
import { confirmSmsReply } from './sms-confirm-reply';
import { eventSigner } from './sendgrid-events';

const hour = 3_600_000;

test('[CONT-016] a sent preference link applies confirmed choices only to its reader', async ({ page }) => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner(), { sms: true });
  try {
    let cookie = await site.open();
    await json(await site.call('/api/settings/sender', { method: 'PUT', cookie, body: sender }), 200);
    const now = () => site.control('/_golive/clock');
    const advance = (advanceMs: number) => site.control('/_golive/clock', { advanceMs });
    const day = 24 * hour;
    const brisbaneTime = ((await now()).now + 10 * hour) % day;
    await advance((12 * hour - brisbaneTime + day) % day);
    await site.control('/_golive/sender-evidence');
    const first = 'dahlia@example.test', second = 'iris@example.test';
    await confirmedContact(site, edge, cookie, first, 'Dahlia');
    await confirmedContact(site, edge, cookie, first, 'Dahlia', 'promotions');
    await confirmedContact(site, edge, cookie, second, 'Iris');
    const historicalTopic = `Garden archive ${'subscription '.repeat(13).trim()}`;
    await confirmedContact(site, edge, cookie, first, 'Dahlia', historicalTopic);

    const settings = '/api/settings/subscriber-preferences';
    expect((await site.call(settings, { method: 'PUT', body: {} })).status).toBe(401);
    await json(await site.call('/api/settings/properties', {
      method: 'POST', cookie, body: { key: 'garden', label: 'Garden name', type: 'text', options: [] },
    }), 201);
    await json(await site.call(settings, { method: 'PUT', cookie, body: {
      frequencies: [7], displayName: true, textFields: ['garden'],
    } }), 200);

    const { sms } = await json(await site.call('/api/contacts/consent', { cookie }), 200);
    const phone = '+61422222222';
    const consentTime = new Date((await now()).now - 60_000).toISOString();
    const { contact: smsContact } = await json(await site.call('/api/contacts/consent', { method: 'POST', cookie, body: {
      ...consent, contact: { email: first, phone }, channel: 'sms', permissionMethod: 'written', affirmed: true, expressWrittenConsent: true,
      brandOrLegalSender: sms.brand, smsProgram: sms.programme, messageCategory: sms.category,
      frequencyDisclosure: sms.frequency, destinationJurisdiction: sms.jurisdiction, consentText: sms.consentText,
      timeZone: 'Australia/Brisbane', locationSource: 'Signed market form', locationRecordedAt: consentTime, occurredAt: consentTime,
    } }), 201);
    await site.control('/_golive/cron');
    await expect.poll(() => edge.sms.sends.length, { timeout: 60_000 }).toBe(1);
    await confirmSmsReply(site, edge);
    expect(await site.rows(`SELECT sms_status FROM contacts WHERE id='${smsContact.id}'`)).toEqual([{ sms_status: 'subscribed' }]);

    const due = new Date((await now()).now + hour);
    const opening = await draftCampaign(site, cookie, 'Welcome to the garden', [first, second], due);
    await approve(site, cookie, opening);
    await advance(hour + 1);
    expect((await dispatch(site, opening.campaignId, due)).map(row => row.transport_disposition)).toEqual(['accepted', 'accepted']);

    const sentLink = (email: string) => {
      const sent = edge.sends.find(message => message.to === email && message.body.headers?.['List-Unsubscribe']);
      const html = sent?.body.content.find((part: { type: string }) => part.type === 'text/html').value;
      const text = sent?.body.content.find((part: { type: string }) => part.type === 'text/plain').value;
      const link = /https:\/\/[^\s]+\/preferences\/[^\s]+/.exec(text)?.[0];
      expect(link).toBeTruthy();
      expect(html).toContain(`href="${link}"`);
      return site.local(link!);
    };
    const readerUrl = sentLink(first), otherUrl = sentLink(second);
    expect(readerUrl).not.toBe(otherUrl);
    const otherCompany = await installation(edge, eventSigner(), { origin: 'https://another-mango.example.test' });
    try {
      const foreignLink = otherCompany.runtime.url + new URL(readerUrl).pathname;
      const response = await fetch(foreignLink);
      expect(response.status).toBe(404);
      expect(await response.text()).not.toContain(first);
      expect(await otherCompany.count('subscriber_preferences')).toBe(0);
    } finally {
      await otherCompany.runtime.close();
    }

    await advance(48 * hour);
    await site.control('/_golive/sender-evidence');
    const nextDue = new Date((await now()).now + hour);
    const queued = await draftCampaign(site, cookie, 'Already approved', [first, second], nextDue);
    await approve(site, cookie, queued);
    const queuedPromotion = await draftCampaign(site, cookie, 'Approved promotions', [first], nextDue);
    await json(await site.call(`/api/campaign-revisions/${queuedPromotion.revisionId}`, {
      method: 'PATCH', cookie, body: { messageCategory: 'promotions' },
    }), 200);
    await approve(site, cookie, queuedPromotion);
    const evidence = () => site.rows(`SELECT contact_id, kind, detail, occurred_at FROM contact_history
      WHERE kind IN ('subscriber-preferences', 'preference-unsubscribe') ORDER BY occurred_at, id`);
    const scanner = await fetch(readerUrl, { headers: { 'User-Agent': 'SecurityScanner' } });
    expect(scanner.status).toBe(200);
    expect(scanner.headers.get('Cache-Control')).toBe('no-store');
    expect(scanner.headers.get('Referrer-Policy')).toBe('no-referrer');
    expect(scanner.headers.get('Set-Cookie')).toBeNull();
    expect(await scanner.text()).not.toContain(second);
    expect((await fetch(readerUrl, { method: 'HEAD' })).status).toBe(200);
    const submit = (url: string, body: URLSearchParams, origin?: string) => fetch(url, {
      method: 'POST', body, ...(origin ? { headers: { Origin: origin } } : {}),
    });
    expect((await submit(readerUrl, new URLSearchParams({ pause: '30' }))).status).toBe(400);
    expect((await fetch(readerUrl + 'invalid')).status).toBe(404);
    expect(await evidence()).toEqual([]);

    const checks = async (campaign: { campaignId: string; revisionId: string }) => json(await site.call(
      `/api/campaigns/${campaign.campaignId}/checks`, { method: 'POST', cookie, body: { revisionId: campaign.revisionId } },
    ), 200);
    const later = await draftCampaign(site, cookie, 'Later newsletter', [first, second], nextDue);
    expect((await checks(later)).eligibleCount).toBe(2);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(readerUrl);
    const topic = page.getByLabel('Email topic: newsletter');
    await expect(topic).toHaveValue('yes');
    await expect(page.getByLabel('Email topic: promotions')).toHaveValue('yes');
    await expect(page.getByLabel('Email frequency').locator('option')).toHaveCount(2);
    await expect(page.getByLabel('Pause marketing').locator('option[value="60"]')).toHaveCount(1);
    await expect(page.getByLabel('Pause marketing').locator('option[value="90"]')).toHaveCount(1);
    await topic.selectOption('no');
    await page.getByLabel('Email frequency').selectOption('7');
    await page.getByLabel('Pause marketing').selectOption('30');
    const longName = 'Dahlia '.repeat(26).trim();
    await page.getByLabel('Display name').fill(longName);
    await page.getByLabel('Garden name').fill('The Spring Beds');
    const filled = await page.locator('form').first().evaluate(form => new URLSearchParams(
      [...new FormData(form as HTMLFormElement).entries()].map(([key, value]) => [key, String(value)]),
    ).toString());
    const change = new URLSearchParams(filled);
    change.set('action', 'save');
    expect((await submit(readerUrl, change, 'https://elsewhere.example.test')).status).toBe(403);
    await page.getByRole('button', { name: 'Confirm changes' }).click();
    await expect(page.getByRole('heading', { name: 'Preferences saved' })).toBeVisible();
    expect((await submit(readerUrl, change)).status).toBe(409);

    const [record] = await evidence();
    expect(await evidence()).toHaveLength(1);
    expect(JSON.parse(record.detail)).toMatchObject({
      topics: [{ name: 'newsletter', subscribed: false }], frequency: 7, pausedUntil: record.occurred_at + 30 * 24 * hour,
    });
    const paused = new Date(record.occurred_at + (30 * 24 + 10) * hour).toISOString().slice(0, 16).replace('T', ' ');
    expect(await (await fetch(readerUrl)).text()).toContain(`Marketing is paused until ${paused} (Australia/Brisbane).`);
    const profile = await json(await site.call(`/api/contacts/${record.contact_id}/personalisation`, { cookie }), 200);
    expect(profile.values).toMatchObject({ displayName: longName, garden: 'The Spring Beds' });

    await page.goto(otherUrl);
    await expect(page.getByLabel('Email topic: newsletter')).toHaveValue('yes');
    await expect(page.getByLabel('Email topic: promotions')).toHaveCount(0);
    await expect(page.getByLabel('Display name')).toHaveValue('Iris');
    await expect(page.getByLabel('Email frequency')).toHaveValue('0');
    expect(await page.locator('main').innerText()).not.toContain(first);
    const review = await checks(later);
    expect(review.eligibleCount).toBe(1);
    expect(review.exclusions).toEqual(expect.arrayContaining([
      { reason: 'topic-unsubscribed', count: 1 }, { reason: 'paused-by-recipient', count: 1 },
    ]));

    await advance(hour + 1);
    const dispatched = await dispatch(site, queued.campaignId, nextDue);
    expect(dispatched).toEqual([
      expect.objectContaining({ email: first, transport_disposition: 'skipped', skip_reason: 'topic-unsubscribed' }),
      expect.objectContaining({ email: second, transport_disposition: 'accepted' }),
    ]);
    expect(await dispatch(site, queuedPromotion.campaignId, nextDue)).toEqual([
      expect.objectContaining({ email: first, transport_disposition: 'skipped', skip_reason: 'paused-by-recipient' }),
    ]);

    const promotions = await draftCampaign(site, cookie, 'Seasonal promotions', [first], new Date((await now()).now + hour));
    await json(await site.call(`/api/campaign-revisions/${promotions.revisionId}`, {
      method: 'PATCH', cookie, body: { messageCategory: 'promotions' },
    }), 200);
    expect((await checks(promotions)).exclusions).toContainEqual({ reason: 'paused-by-recipient', count: 1 });
    await page.goto(readerUrl);
    await page.getByLabel('Pause marketing').selectOption('0');
    await page.getByRole('button', { name: 'Confirm changes' }).click();
    await expect(page.getByRole('heading', { name: 'Preferences saved' })).toBeVisible();
    expect((await checks(promotions)).exclusions).toContainEqual({ reason: 'recipient-frequency-window', count: 1 });
    await advance(7 * 24 * hour);
    cookie = await site.open();
    expect((await checks(promotions)).eligibleCount).toBe(1);

    await page.goto(readerUrl);
    await page.getByRole('button', { name: 'Confirm unsubscribe from all' }).click();
    await expect(page.getByRole('heading', { name: 'You are unsubscribed' })).toBeVisible();
    expect((await checks(promotions)).eligibleCount).toBe(0);
    expect((await evidence()).filter(row => row.kind === 'preference-unsubscribe')).toEqual([
      expect.objectContaining({ contact_id: record.contact_id }),
    ]);
    expect(await site.rows("SELECT channel FROM surviving_opt_outs WHERE reason='preference-unsubscribe' ORDER BY channel"))
      .toEqual([{ channel: 'email' }, { channel: 'sms' }]);
    expect(await site.rows(`SELECT channel_status FROM contact_phones WHERE phone_e164='${phone}'`))
      .toEqual([{ channel_status: 'unsubscribed' }]);
    expect(await site.rows(`SELECT message_unsubscribed_at, unsubscribe_method FROM recipient_steps
      WHERE campaign_id='${opening.campaignId}' AND destination='${first}'`)).toEqual([
      { message_unsubscribed_at: (await evidence()).at(-1)?.occurred_at, unsubscribe_method: 1 },
    ]);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});

test('[CAMP-003][CAMP-007] a queued approval preserves the earlier email footer', async () => {
  const edge = await providerEdge();
  const site = await installation(edge, eventSigner());
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', { method: 'PUT', cookie, body: sender }), 200);
    await site.control('/_golive/sender-evidence');
    const email = 'historic-reader@example.test';
    await confirmedContact(site, edge, cookie, email, 'Historic Reader');
    const due = new Date((await site.control('/_golive/clock')).now + hour);
    const campaign = await draftCampaign(site, cookie, 'Previously approved letter', [email], due);
    await approve(site, cookie, campaign);
    // Recreate the saved flag supplied by the migration for a queued legacy approval.
    await site.runtime.sql(`UPDATE campaign_revisions SET preference_link_enabled=0 WHERE id='${campaign.revisionId}' RETURNING id`);
    await site.control('/_golive/clock', { advanceMs: hour + 1 });
    expect(await dispatch(site, campaign.campaignId, due)).toEqual([
      expect.objectContaining({ email, transport_disposition: 'accepted' }),
    ]);
    const sent = edge.sends.find(message => message.to === email && message.body.headers?.['List-Unsubscribe']);
    expect(sent).toBeDefined();
    for (const part of sent!.body.content) {
      expect(part.value).toContain('/unsubscribe/');
      expect(part.value).not.toContain('/preferences/');
    }
    expect(await site.count('public_action_tokens')).toBeGreaterThan(0);
    expect(await site.rows("SELECT id FROM public_action_tokens WHERE purpose='subscriber-preferences'")).toEqual([]);
  } finally {
    await site.runtime.close();
    await edge.close();
  }
});
