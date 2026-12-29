import { expect, type Page, type Response } from '@playwright/test';
import type { CampaignCollection, CampaignDetail } from '../../src/core/app/client/lib/types';
import { hydrated, openPage, reloadPage } from '../support/navigation';
import { saveFullDraft } from '../support/save-full-draft';

export async function savedDraftJourney(page: Page, origin: string) {
  await page.setViewportSize({width: 1440, height: 1000});
  await openPage(page, origin + '/app/campaigns');
  const button = (name: string) => page.getByRole('button', {name, exact: true});
  const field = (name: string) => page.getByRole('textbox', {name, exact: true});
  const drafts = async () => {
    const response = await page.request.get(`${origin}/api/campaigns?state=draft`);
    expect(response.status()).toBe(200);
    return (await response.json() as CampaignCollection).campaigns;
  };
  const before = new Set((await drafts()).map(draft => draft.id));
  await button('New campaign').click();
  const [created] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url() === origin + '/api/campaigns'),
    button('Blank newsletter').click(),
  ]);
  expect(created.status()).toBe(201);
  // Review replaces the document and can evict the POST body. Identify the
  // new draft independently of the destination in this isolated workspace.
  const added = (await drafts()).filter(draft => !before.has(draft.id));
  expect(added).toHaveLength(1);
  const {id: campaignId, activeRevisionId: revisionId} = added[0];
  if (!revisionId) throw new Error('The new draft has no active revision.');
  await page.waitForURL(`${origin}/app/campaigns/${campaignId}/review`);
  await hydrated(page);
  const readSaved = async () => {
    const response = await page.request.get(`${origin}/api/campaigns/${campaignId}`);
    expect(response.status()).toBe(200);
    const {campaign, revision} = await response.json() as CampaignDetail;
    expect(campaign).toMatchObject({id: campaignId, state: 'draft', activeRevisionId: revisionId});
    expect(revision).toMatchObject({id: revisionId, campaignId, state: 'draft'});
    const {name, emailSubject, emailBody, emailText, updatedAt} = revision!;
    return {name, emailSubject, emailBody, emailText, updatedAt};
  };

  const previews = page.getByRole('region', {name: 'Saved revision previews'});
  const email = previews.frameLocator('iframe[title="Saved email preview"]').locator('body');
  const plain = previews.locator('.message-preview--plain');
  const name = 'Folded planes · Gallery study';
  const saved = async (title: string, room: string) => {
    await expect(previews.getByRole('heading', {name: title, exact: true})).toBeVisible();
    await expect(plain).toContainText(name);
    for (const mode of ['Desktop email', 'Mobile email']) {
      await button(mode).click();
      await expect(email).toContainText(`${room} Plaster studies.`, {useInnerText: true});
    }
    expect((await plain.locator('.preview-plain-text').innerText()).split('\n').slice(0, 2)).toEqual([room, 'Plaster studies.']);
  };

  await field('Campaign name').fill(name);
  await field('Email subject').fill('Folded plane');
  const body = field('Email body');
  await body.click();
  await page.keyboard.insertText('West room.');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('Plaster studies.');
  await expect(field('Plain-text email')).toHaveValue('West room.\nPlaster studies.');
  await saveFullDraft(page, revisionId);
  const west = await readSaved();
  expect(west).toMatchObject({name, emailSubject: 'Folded plane'});
  expect(west.emailText.split('\n').slice(0, 2)).toEqual(['West room.', 'Plaster studies.']);

  await button('HTML mode').click();
  const original = await body.inputValue();
  expect(west.emailBody).toContain(original);
  await body.fill('<p>East room.</p><p>Plaster studies.</p>');
  // The pending edit replaces the previous save acknowledgement.
  const draftStatus = page.locator('.review-page > :is(.action-notice, .unsaved-notice)[role="status"]');
  await expect(draftStatus).toHaveCount(1);
  await expect(draftStatus.getByRole('button', {name: 'Discard changes', exact: true})).toBeVisible();
  await expect(button('Save changes')).toBeEnabled();
  await expect(field('Plain-text email')).toHaveValue('East room.\nPlaster studies.');
  await expect(plain.locator('time')).toHaveAttribute('datetime', west.updatedAt);
  await saved('Folded plane', 'West room.');
  expect(await readSaved()).toEqual(west);
  await body.fill(original);
  await expect(button('Discard changes')).toHaveCount(0);
  await expect(field('Plain-text email')).toHaveValue('West room.\nPlaster studies.');
  expect(await readSaved()).toEqual(west);

  await field('Email subject').fill('Folded planes');
  await body.fill('<p>North room.</p><p>Plaster studies.</p>');
  await button('Rich text').click();
  await saved('Folded plane', 'West room.');
  expect(await readSaved()).toEqual(west);
  await saveFullDraft(page, revisionId);
  await reloadPage(page);
  const north = await readSaved();
  expect(north).toMatchObject({name, emailSubject: 'Folded planes'});
  expect(north.emailBody).toContain('<p>North room.</p><p>Plaster studies.</p>');
  expect(north.emailText.split('\n').slice(0, 2)).toEqual(['North room.', 'Plaster studies.']);
  await expect(plain.locator('time')).toHaveAttribute('datetime', north.updatedAt);
  await expect(field('Campaign name')).toHaveValue(name);
  await expect(field('Email subject')).toHaveValue('Folded planes');
  await saved('Folded planes', 'North room.');
  await expect(field('Plain-text email')).toHaveValue('North room.\nPlaster studies.');

  // A destination added outside the body becomes part of both messages on save.
  const sizeUrl = origin + '/api/campaign-authoring/email-size';
  const meter = page.getByRole('status', {name: 'Email sent size'});
  const measurement = () => page.waitForResponse(response =>
    response.url() === sizeUrl && response.request().method() === 'POST', {timeout: 15_000});
  const displayed = async (response: Response) => {
    expect(response.status()).toBe(200);
    const {htmlBytes, textBytes} = await response.json();
    await expect(meter).toContainText(String(htmlBytes));
    await expect(meter).toContainText(String(textBytes));
    return {htmlBytes, textBytes};
  };
  const title = field('Campaign name');
  const [withoutLink] = await Promise.all([measurement(), title.fill('Gallery @ noon')]);
  const originalSize = await displayed(withoutLink);
  const destination = 'https://gallery.example.test/hours';
  await button('Add destination link').click();
  await field('Link 1 label').fill('Opening hours');
  const [blocked] = await Promise.all([measurement(), field('Link 1 destination').fill(destination)]);
  expect(blocked.status()).toBe(400);
  const {fields} = await blocked.json();
  expect(fields.name).toMatch(/\S/);
  await expect(meter).toContainText(fields.name);
  // Finishing a save also remeasures the current draft. Observe that
  // refusal before interrupting the next, corrected measurement.
  const [refusal, remeasured] = await Promise.all([
    page.waitForResponse(response => response.url() === origin + '/api/campaign-revisions/' + revisionId + '?review=true'
      && response.request().method() === 'PATCH'),
    measurement(),
    button('Save full draft').click(),
  ]);
  expect(refusal.status()).toBe(400);
  expect(remeasured.status()).toBe(400);
  expect((await remeasured.json()).fields.name).toBe(fields.name);
  await expect(meter).toContainText(fields.name);
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(title).toHaveValue('Gallery @ noon');
  await expect(field('Link 1 destination')).toHaveValue(destination);
  expect(await readSaved()).toEqual(north);

  // Truncate a real success at the browser. No stale or invented byte counts.
  await page.route(sizeUrl, async route => {
    const response = await route.fetch();
    await route.fulfill({response, body: (await response.text()).slice(0, -1)});
  }, {times: 1});
  const [damaged] = await Promise.all([measurement(), title.fill(name)]);
  expect(damaged.request().postDataJSON().name).toBe(name);
  expect(damaged.status()).toBe(200);
  await expect(meter).toHaveAttribute('aria-busy', 'false');
  await expect(meter).toHaveText(/\S/);
  await expect(meter).not.toContainText(/\d|NaN|undefined/);
  await expect(meter).not.toContainText(fields.name);

  // Clearing the postal address uses the configured address, just as Save does.
  const [corrected] = await Promise.all([measurement(), field('Physical postal address').fill('')]);
  const size = await displayed(corrected);
  expect(size.htmlBytes).toBeGreaterThan(originalSize.htmlBytes);
  expect(size.textBytes).toBeGreaterThan(originalSize.textBytes);
  expect(await readSaved()).toEqual(north);
  await saveFullDraft(page, revisionId);
  const linked = await readSaved();
  expect(linked.emailBody).toContain(destination);
  expect(linked.emailText).toContain(destination);
  await reloadPage(page);
  await expect(meter).toContainText(String(size.htmlBytes));
  await expect(meter).toContainText(String(size.textBytes));
  expect(await readSaved()).toEqual(linked);
}
