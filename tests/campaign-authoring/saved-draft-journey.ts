import { expect, type Page } from '@playwright/test';
import { hydrated, openPage, reloadPage } from '../support/navigation';
import { saveFullDraft } from '../support/save-full-draft';

export async function savedDraftJourney(page: Page, origin: string) {
  await page.setViewportSize({width: 1440, height: 1000});
  await openPage(page, origin + '/app/campaigns');
  const button = (name: string) => page.getByRole('button', {name, exact: true});
  const field = (name: string) => page.getByRole('textbox', {name, exact: true});
  await button('New campaign').click();
  const [created] = await Promise.all([
    page.waitForResponse(response => response.request().method() === 'POST' && response.url() === origin + '/api/campaigns'),
    button('Blank newsletter').click(),
  ]);
  const {campaignId, revisionId} = await created.json();
  await page.waitForURL(`${origin}/app/campaigns/${campaignId}/review`);
  await hydrated(page);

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

  await button('HTML mode').click();
  const original = await body.inputValue();
  await body.fill('<p>East room.</p><p>Plaster studies.</p>');
  await expect(button('Discard changes')).toBeVisible();
  await expect(page.getByRole('status').filter({hasText: 'Draft saved.'})).toHaveCount(0);
  await expect(field('Plain-text email')).toHaveValue('East room.\nPlaster studies.');
  await saved('Folded plane', 'West room.');
  await body.fill(original);
  await expect(button('Discard changes')).toHaveCount(0);

  await field('Email subject').fill('Folded planes');
  await body.fill('<p>North room.</p><p>Plaster studies.</p>');
  await button('Rich text').click();
  await saved('Folded plane', 'West room.');
  await saveFullDraft(page, revisionId);
  await reloadPage(page);
  await expect(field('Campaign name')).toHaveValue(name);
  await expect(field('Email subject')).toHaveValue('Folded planes');
  await saved('Folded planes', 'North room.');
  await expect(field('Plain-text email')).toHaveValue('North room.\nPlaster studies.');
}
