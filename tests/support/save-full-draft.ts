import {expect, type Page} from '@playwright/test';

export async function saveFullDraft(page: Page, revisionId: string) {
  const [response] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method() === 'PATCH'
        && url.pathname === `/api/campaign-revisions/${revisionId}` && url.searchParams.get('review') === 'true';
    }),
    page.getByRole('button', {name: 'Save full draft', exact: true}).click(),
  ]);
  expect(response.status()).toBe(200);
  await expect(page.getByRole('status').filter({hasText: 'Draft saved.'})).toBeVisible();
}
