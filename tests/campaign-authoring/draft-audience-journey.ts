import { expect, type Page, type TestInfo } from '@playwright/test';
import { openPage, reloadPage } from '../support/navigation';
import { saveFullDraft } from '../support/save-full-draft';

// A colleague must be able to check the audience before deciding on a date.
export async function draftAudienceJourney(page: Page, origin: string, sql: (query: string) => Promise<unknown>, info: TestInfo) {
  const viewport = page.viewportSize();
  const post = async (path: string, data: object, status = 200) => {
    const response = await page.request.post(origin + '/api' + path, {headers: {Origin: origin}, data});
    expect(response.status()).toBe(status);
    return response.json();
  };
  const importReaders = async (name: string, rows: string[]) => {
    const at = new Date(Date.now() - 86_400_000).toISOString();
    const csv = 'Email Address,First Name,OPTIN_TIME,CONFIRM_TIME\n' + rows.map(row => `${row},${at},${at}`).join('\n');
    const {fingerprint} = await post('/audience/import-preview', {
      files: [{name, preset: 'csv-subscribed', csv}],
      consent: {brandOrLegalSender: 'Authoring test', messageCategory: 'newsletter', frequencyDisclosure: 'Weekly',
        destinationJurisdiction: 'AU', consentText: 'Send the weekly workshop letter.', consentVersion: 'workshop-v1'},
    });
    let {job} = await post('/audience/imports', {fingerprint});
    for (let attempt = 0; attempt < 10 && ['queued', 'applying'].includes(job.state); attempt++) {
      ({job} = await post(`/audience/imports/${job.id}/resume`, {}));
    }
    expect(job.state).toBe('completed');
  };
  const readers = async () => {
    const result = await page.request.get(origin + '/api/audience');
    expect(result.status()).toBe(200);
    return (await result.json()).contacts.filter((row: {email: string | null}) => row.email?.endsWith('@fir.example.test')) as
      Array<{id: string; email: string; emailStatus: string}>;
  };
  await importReaders('workshop.csv', ['bea@fir.example.test,Bea', 'reader@fir.example.test,', 'past@fir.example.test,Perry']);
  const {campaignId, revisionId} = await post('/campaigns', {mode: 'blank'}, 201);
  const review = async () => {
    const result = await page.request.get(`${origin}/api/campaigns/${campaignId}/review`);
    expect(result.status()).toBe(200);
    return result.json();
  };
  const button = (name: string) => page.getByRole('button', {name, exact: true});
  const field = (name: string) => page.getByLabel(name, {exact: true});
  const live = field('Live audience estimate');
  const title = 'Fir workshop offer';
  const letter = '<p>Hello {{displayName | fallback: guest}}.</p><p>Fir workshop, 15% off.</p>';
  await openPage(page, `${origin}/app/campaigns/${campaignId}/review`);
  await field('Campaign name').fill(title);
  await field('Email subject').fill('A seat for {{displayName | fallback: guest}}');
  await field('Email preheader').fill('Use the west door.');
  await button('HTML mode').click();
  await field('Email body').fill(letter);
  await field('Include 1 field').selectOption('contact:email');
  await field('Include 1 comparison').selectOption('contains');
  await field('Include 1 value').fill('@fir.example.test');
  await saveFullDraft(page, revisionId);
  const saved = await review();
  expect(saved.steps).toEqual([]);
  expect(saved.audience).toMatchObject({candidateCount: 3, eligibleCount: 3, excludedCount: 0});
  expect(saved.audienceChannelCounts).toMatchObject([{channel: 'email', eligibleContactCount: 3, fallbackContactCount: 1, recipientStepCount: 0}]);

  // Only the historical separate plain part needs fixture arrangement.
  await sql(`UPDATE campaign_revisions SET email_text=replace(email_text,'guest','neighbour') WHERE id='${revisionId}'`);
  const prior = (await review()).revision;
  const left = (await readers()).find(row => row.email === 'past@fir.example.test')!;
  await post(`/contacts/${left.id}/opt-out`, {channel: 'email'});
  await importReaders('return.csv', [
    'june@fir.example.test,June', 'JUNE@fir.example.test,June', 'past@fir.example.test,Perry',
  ]);
  const current = await readers();
  expect(current).toHaveLength(4);
  expect(current.filter(row => row.emailStatus === 'unsubscribed').map(row => row.id)).toEqual([left.id]);

  await page.setViewportSize({width: 390, height: 844});
  await openPage(page, origin + '/app/campaigns');
  const estimate = page.waitForResponse(r => r.url() === origin + '/api/campaign-authoring/audience'
    && r.request().method() === 'POST' && r.request().postDataJSON().campaignId === campaignId);
  await page.getByRole('link').filter({hasText: title}).click();
  await expect(field('Campaign name')).toHaveValue(title);
  const estimated = await estimate;
  expect(await estimated.json()).toMatchObject({candidateCount: 4, eligibleCount: 3, excludedCount: 1,
    channelCounts: [{channel: 'email', stepCount: 0, eligibleContactCount: 3, recipientStepCount: 0}]});
  // Existing channels-only clients still ask for one step per channel.
  const {readersOnly, ...selection} = estimated.request().postDataJSON();
  expect(readersOnly).toBe(true);
  expect((await post('/campaign-authoring/audience', selection)).channelCounts).toMatchObject([
    {channel: 'email', stepCount: 1, eligibleContactCount: 3, recipientStepCount: 3},
  ]);
  await post('/campaign-authoring/audience', {...selection, readersOnly: true, stepCounts: {email: 1, sms: 0}}, 400);
  await page.locator('a[href="#current-audience"]').click();
  await expect(live).toBeInViewport();
  await expect(live).toContainText(/4 candidates.*3 eligible.*1 excluded/);
  await expect(live).toContainText(/email unsubscribed.*1/i);
  const snapshot = page.locator('.audience-snapshot');
  const count = (label: string) => snapshot.locator('dl > div').filter({has: page.getByText(label, {exact: true})}).locator('dd');
  const previous = live.locator('a[href="#saved-audience"]');
  await expect(live).toContainText(/3 candidates.*3 eligible.*0 excluded/);
  await live.screenshot({path: info.outputPath('draft-audience-return-390.png')});
  await previous.click();
  await expect(snapshot).toBeInViewport();
  await expect(count('Candidates')).toHaveText('3');
  await expect(count('Eligible contacts')).toHaveText('3');
  // Another edit to the source while Review stays open must update both
  // displays even though the draft rule itself has not changed.
  await importReaders('later.csv', ['luc@fir.example.test,Luc']);
  expect(await readers()).toHaveLength(5);
  const refresh = async (label: string) => {
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === `${origin}/api/campaigns/${campaignId}/checks` && r.request().method() === 'POST'),
      button(label).click(),
    ]);
    expect(response.status()).toBe(200);
    return response.json();
  };
  const checked = await refresh('Refresh audience and checks');
  expect(checked).toMatchObject({candidateCount: 5, eligibleCount: 4, exclusions: [{reason: 'email-unsubscribed', count: 1}],
    channelCounts: [{channel: 'email', eligibleContactCount: 4, fallbackContactCount: 1, recipientStepCount: 0}]});
  expect(checked.blockers).toContainEqual(expect.objectContaining({kind: 'schedule.steps'}));
  expect(checked.blockers).toContainEqual(expect.objectContaining({kind: 'audience.eligible', detail: expect.stringContaining('estimate')}));
  await expect(page.getByText('No eligible candidate can be scheduled.', {exact: false})).toHaveCount(0);
  await expect(live).toContainText(/5 candidates.*4 eligible.*1 excluded/);
  await expect(previous).toHaveCount(0);
  await expect(count('Candidates')).toHaveText('5');
  await expect(count('Excluded')).toHaveText('1');
  await expect(count('Eligible contacts')).toHaveText('4');
  await expect(field('Saved audience exclusions')).toContainText(/email unsubscribed\s*1/i);
  await expect(field('Personalisation fallback counts')).toContainText('1 of 4');
  await expect(button('Approve & schedule')).toBeDisabled();
  const reread = await review();
  expect(reread.revision).toEqual(prior);
  expect(reread.steps).toEqual([]);
  expect(reread.audience.asOfAt).toBe(checked.asOf);
  expect(JSON.parse(reread.audience.exclusions)).toEqual(checked.exclusions);
  expect(reread.audienceChannelCounts).toMatchObject(checked.channelCounts);
  await snapshot.screenshot({path: info.outputPath('draft-audience-checked-390.png')});

  await button('Mobile email').click();
  const html = page.frameLocator('iframe[title="Saved email preview"]').locator('body');
  await expect(html).toContainText('Fir workshop, 15% off.');
  await expect(page.locator('.preview-plain-fallback')).toContainText('Hello neighbour.');
  const unnamed = current.find(row => row.email === 'reader@fir.example.test')!;
  const asReader = async () => {
    await page.locator('summary').filter({hasText: 'Preview as a contact'}).click();
    await field('Contact email or phone').fill(unnamed.email);
    await button('Find preview contact').click();
    await field('Preview contact').selectOption(unnamed.id);
    await expect(page.locator('.message-preview--plain .preview-plain-text')).toContainText('Hello neighbour.');
  };
  await asReader();
  await expect(html).toContainText('Hello guest.');
  // Keep the selected reader, then bring the actual frame into view so
  // Chromium paints the greeting even on a short phone screen.
  await page.locator('summary').filter({hasText: 'Preview as a contact'}).click();
  await page.locator('iframe[title="Saved email preview"]').scrollIntoViewIfNeeded();
  await expect(html.getByText('Hello guest.')).toBeInViewport();
  await page.screenshot({path: info.outputPath('draft-greeting-html-390.png')});
  await page.locator('.message-preview--plain').screenshot({path: info.outputPath('draft-greeting-text-390.png')});
  // Even a current insert must not silently regenerate this reader's plain greeting.
  const block = await post('/reusable-email-blocks', {name: 'Workshop doors', block: {html: '<p>Doors open at noon.</p>'}}, 201);
  const refused = await post(`/reusable-email-blocks/${block.id}/place`, {
    target: {kind: 'campaign', id: revisionId}, version: block.version,
    savedAt: Date.parse(prior.updatedAt), emailBody: letter,
  }, 409);
  expect(refused.error).toBe('separate_plain_text');
  expect((await review()).revision).toEqual(prior);
  await field('Email preheader').fill('Use the east door.');
  await button('Save changes').click();
  await button('Keep editing').click();
  expect((await review()).revision).toEqual(prior);
  await button('HTML mode').click();
  await field('Email body').fill(letter.replace('guest', 'neighbour'));
  await saveFullDraft(page, revisionId);
  await reloadPage(page);
  await expect(field('Email preheader')).toHaveValue('Use the east door.');
  await expect(page.locator('.preview-plain-fallback')).toContainText('Hello neighbour.');
  await expect(field('Personalisation fallback counts')).toContainText('1 of 4');
  await asReader();
  await expect(html).toContainText('Hello neighbour.');
  expect((await review()).revision).toMatchObject({id: revisionId, state: 'draft', emailText: prior.emailText, approvedAt: null});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

  // A real zero and an unknown count must stay distinct.
  await field('Include 1 value').fill(left.email);
  await expect(live).toContainText(/1 candidate.*0 eligible.*1 excluded/);
  await saveFullDraft(page, revisionId);
  await expect(count('Eligible contacts')).toHaveText('0');
  await expect(field('Saved audience exclusions')).toContainText(/email unsubscribed\s*1/i);
  await field('Include 1 value').fill('@fir.example.test');
  await button('Add exclusion').click();
  await field('Exclude 1 field').selectOption('cart:productId');
  await field('Exclude 1 value').fill('fir-kit');
  await expect(live.getByRole('alert')).toContainText(/cart/i);
  await saveFullDraft(page, revisionId);
  expect(await refresh('Recheck sources')).toMatchObject({sourceStatus: 'unavailable',
    candidateCount: null, eligibleCount: null, exclusions: null, channelCounts: null});
  const unavailable = await review();
  expect(unavailable.audience).toBeUndefined();
  expect(unavailable.audienceChannelCounts).toEqual([]);
  expect(unavailable.checks).toContainEqual(expect.objectContaining({kind: 'audience.source-freshness', blocking: true}));
  for (const kind of ['audience.eligible', 'audience.recheck', 'audience.exclusions']) {
    expect(unavailable.checks).not.toContainEqual(expect.objectContaining({kind, status: 'passed'}));
  }
  await expect(snapshot.locator('dd')).toHaveCount(0);
  await expect(live.getByRole('alert')).toContainText(/cart/i);
  await live.screenshot({path: info.outputPath('draft-audience-unavailable-390.png')});
  await button('Remove exclusion 1').click();
  await saveFullDraft(page, revisionId);
  await expect(count('Eligible contacts')).toHaveText('4');
  if (viewport) await page.setViewportSize(viewport);
}
