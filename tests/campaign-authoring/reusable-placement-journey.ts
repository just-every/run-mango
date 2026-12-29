import { expect, type Page, type Request } from '@playwright/test';
import type { CampaignDetail } from '../../src/core/app/client/lib/types';
import { openPage, reloadPage } from '../support/navigation';
import { saveFullDraft } from '../support/save-full-draft';

export async function reusablePlacementJourney(page: Page, runtime: {
  url: string; token: string; sql: (query: string) => Promise<unknown>;
}) {
  const {url: origin, sql} = runtime;
  const headers = { Origin: origin };
  const create = async (path: string, data: object) => {
    const result = await page.request.post(origin + path, {headers, data});
    expect(result.status()).toBe(201);
    return result.json();
  };
  const {campaignId, revisionId} = await create('/api/campaigns', {});
  const campaignUrl = origin + '/api/campaigns/' + campaignId;
  const review = campaignUrl + '/review';
  const path = origin + '/app/campaigns/' + campaignId + '/review';
  const library = '/api/reusable-email-blocks';
  const lantern = await create(library, {name: 'Tide club', block: {html: '<p>Bring a lantern.</p>'}});
  const gate = await create(library, {name: 'Garden gate', block: {html: '<p>Close the gate.</p>'}});
  const original = '<p>Meet on Friday.</p><p>Visit the pier.</p>';
  const correction = original.replace('Friday', 'Saturday');
  const local = original.replace('pier', 'garden');
  const combined = correction.replace('pier', 'garden');
  const footer = '<hr><p>{{physical_address}}</p><p><a href="{{unsubscribe_url}}">Unsubscribe</a></p>';
  const setup = await page.request.patch(origin + '/api/campaign-revisions/' + revisionId, {
    headers, data: {name: 'Tide notes', emailSubject: 'An evening walk', emailBody: original},
  });
  expect(setup.status()).toBe(200);
  const initialStamp = (await setup.json()).savedAt;
  const button = (tab: Page, name: string) => tab.getByRole('button', {name, exact: true});
  const field = (tab: Page, name: string) => tab.getByRole('textbox', {name, exact: true});
  const body = (tab: Page) => field(tab, 'Email body');
  const insert = button(page, 'Insert reusable block');
  const choose = async (id: string) => {
    await button(page, 'Block builder').click();
    await page.getByLabel('Saved reusable block').selectOption(id);
  };
  const check = page.getByRole('region', {name: 'Check the saved draft'});
  const useSaved = async () => {
    await button(page, 'Use saved draft').click();
    await button(page, 'Replace edits with saved draft').click();
    await expect(check).toHaveCount(0);
  };
  // Compare the native review and the actual D1 row, including the linked
  // placements. Identical words in an independent paragraph aren't a link.
  const persisted = async (html: string, ids: string[], firstPosition = 2) => {
    const response = await page.request.get(review);
    expect(response.status()).toBe(200);
    const {campaign, revision} = await response.json() as CampaignDetail;
    expect(campaign).toMatchObject({state: 'draft', activeRevisionId: revisionId});
    expect(revision).toMatchObject({id: revisionId, state: 'draft', emailBody: html + footer, reusableBlockIds: ids});
    const detail = await page.request.get(campaignUrl);
    expect(detail.status()).toBe(200);
    expect((await detail.json()).revision).toMatchObject({
      id: revisionId, emailBody: html + footer, emailText: revision!.emailText, updatedAt: revision!.updatedAt,
    });
    expect(await sql(`SELECT email_body,email_text,email_subject,updated_at,
      (SELECT count(*) FROM reusable_email_block_placements WHERE target_kind='campaign' AND target_id=r.id) AS placements,
      (SELECT group_concat(block_id || '@' || position, ',' ORDER BY position) FROM reusable_email_block_placements
        WHERE target_kind='campaign' AND target_id=r.id) AS blocks
      FROM campaign_revisions r WHERE campaign_id='${campaignId}'`)).toEqual([{
      email_body: html + footer, email_text: revision!.emailText, email_subject: revision!.emailSubject,
      updated_at: Date.parse(revision!.updatedAt), placements: ids.length,
      blocks: ids.map((id, index) => id + '@' + (firstPosition + index)).join(',') || null,
    }]);
    return revision!;
  };
  const previews = async (tab: Page, words: string[], updatedAt: string) => {
    const saved = tab.getByRole('region', {name: 'Saved revision previews'});
    const plain = saved.locator('.message-preview--plain');
    await expect(plain.locator('time')).toHaveAttribute('datetime', updatedAt);
    await expect(plain.locator('.preview-plain-text')).toContainText(words.join('\n'));
    const email = saved.frameLocator('iframe[title="Saved email preview"]').locator('body');
    await expect(email).toContainText(words.join(' '), {useInnerText: true});
  };

  const second = origin + library + '/' + gate.id + '/place';
  let posts = 0;
  const countInsert = (request: Request) => {
    if (request.url() === second && request.method() === 'POST') posts++;
  };
  expect(Date.parse((await persisted(original, [])).updatedAt)).toBe(initialStamp);
  const other = await page.context().newPage();
  try {
    for (const tab of [page, other]) {
      await openPage(tab, path);
      await button(tab, 'HTML mode').click();
      await expect(body(tab)).toHaveValue(original);
    }
    await body(other).fill(correction);
    await saveFullDraft(other, revisionId);
    const before = await persisted(correction, []);
    await body(page).fill(local);
    await field(page, 'Email subject').fill('A moonlit walk');
    await choose(lantern.id);
    const place = origin + library + '/' + lantern.id + '/place';
    const [refusal] = await Promise.all([page.waitForResponse(place), insert.click()]);
    expect(refusal.status()).toBe(409);
    expect(refusal.request().postDataJSON().savedAt).toBe(initialStamp);
    expect(await refusal.json()).toMatchObject({error: 'stale_revision'});
    await expect(check.getByRole('alert')).toContainText('changed');
    await expect(insert).toBeDisabled();
    await expect(button(page, 'Save full draft')).toBeDisabled();
    await expect(field(page, 'Plain-text email')).toHaveValue('Meet on Friday.\nVisit the garden.');
    await button(page, 'Check saved draft').click();
    await expect(check).toContainText('Meet on Saturday.');
    await expect(check).toContainText('Visit the garden.');
    await expect(button(page, 'Continue with my edits')).toHaveCount(0);
    await field(page, 'Email subject').press('Enter');
    const attempt = {target: {kind: 'campaign', id: revisionId}, version: lantern.version, emailBody: local};
    expect((await page.request.post(place, {headers, data: attempt})).status()).toBe(409);
    expect((await page.request.post(place, {headers, data: {...attempt, savedAt: String(initialStamp)}})).status()).toBe(400);
    expect(await persisted(correction, [])).toEqual(before);

    await useSaved();
    await expect(page.getByRole('region', {name: 'Earlier edits from this tab'})).toContainText('Visit the garden.');
    await button(page, 'HTML mode').click();
    await expect(body(page)).toHaveValue(correction);
    await expect(field(page, 'Email subject')).toHaveValue('A moonlit walk');
    await body(page).fill(combined);
    await choose(lantern.id);
    const [accepted] = await Promise.all([page.waitForResponse(place), insert.click()]);
    expect(accepted.status()).toBe(200);
    expect(accepted.request().postDataJSON().savedAt).toBe(Date.parse(before.updatedAt));
    // Replaying the same request cannot append a second copy.
    const replay = await page.request.post(place, {headers, data: accepted.request().postDataJSON()});
    expect(replay.status()).toBe(409);
    expect(await replay.json()).toMatchObject({error: 'stale_revision'});
    const withLantern = combined + lantern.block.html;
    const first = await persisted(withLantern, [lantern.id]);
    expect((await accepted.json()).savedAt).toBe(Date.parse(first.updatedAt));
    expect(first.emailSubject).toBe('An evening walk');
    await expect(field(page, 'Email subject')).toHaveValue('A moonlit walk');
    const words = ['Meet on Saturday.', 'Visit the garden.', 'Bring a lantern.'];
    expect(first.emailText).toBe(words.join('\n') + '\n\n{{physical_address}}\nUnsubscribe ({{unsubscribe_url}})');
    await previews(page, words, first.updatedAt);
    // Reopen in B while A's subject is still unsaved. Both editors see the
    // reconciled paragraphs and one block, with only A's subject pending.
    await reloadPage(other);
    await button(other, 'HTML mode').click();
    await expect(body(other)).toHaveValue(withLantern);
    await expect(field(other, 'Email subject')).toHaveValue(first.emailSubject);
    await previews(other, words, first.updatedAt);
    await saveFullDraft(page, revisionId);
    const named = await persisted(withLantern, [lantern.id]);
    expect(named.emailSubject).toBe('A moonlit walk');

    // A fresh stamp still cannot remove a previously linked source.
    const missing = await page.request.post(second, {headers, data: {
      ...attempt, version: gate.version, savedAt: Date.parse(named.updatedAt), emailBody: combined,
    }});
    expect(missing.status()).toBe(409);
    expect(await missing.json()).toMatchObject({error: 'reusable_block_conflict'});
    expect(await persisted(withLantern, [lantern.id])).toEqual(named);

    // A new paragraph moves the first link. Lose only the browser's
    // answer after the real Worker has committed the second placement.
    const tide = '<p>Low tide at dusk.</p>';
    await button(page, 'HTML mode').click();
    await body(page).fill(combined + tide + lantern.block.html);
    await field(page, 'Email preheader').fill('Pack a picnic');
    await choose(gate.id);
    page.on('request', countInsert);
    await page.route(second, async route => {
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    }, {times: 1});
    await insert.click();
    await expect(check.getByRole('alert')).toContainText(/couldn’t confirm/i);
    await expect(insert).toBeDisabled();
    await expect(button(page, 'Save full draft')).toBeDisabled();
    await page.route(review, route => route.abort(), {times: 1});
    await button(page, 'Check saved draft').click();
    await expect(check).toContainText(/couldn’t read/i);
    await expect(insert).toBeDisabled();
    await button(page, 'Check again').click();
    await expect(check).toContainText('Close the gate.');
    await expect(check).toContainText(/1 linked copy of “Garden gate”/);
    await expect(insert).toBeDisabled();
    const finalHtml = combined + tide + lantern.block.html + gate.block.html;
    const finalWords = [words[0], words[1], 'Low tide at dusk.', words[2], 'Close the gate.'];
    const final = await persisted(finalHtml, [lantern.id, gate.id], 3);
    expect(final.preheader).not.toBe('Pack a picnic');
    await useSaved();
    await expect(field(page, 'Email preheader')).toHaveValue('Pack a picnic');
    await previews(page, finalWords, final.updatedAt);
    await button(page, 'Discard changes').click();
    await expect(field(page, 'Email preheader')).toHaveValue(final.preheader);
    await reloadPage(page);
    await button(page, 'HTML mode').click();
    await expect(body(page)).toHaveValue(finalHtml);
    await previews(page, finalWords, final.updatedAt);
    expect(await persisted(finalHtml, [lantern.id, gate.id], 3)).toEqual(final);
    expect(posts).toBe(1);
    const state = await page.request.get(origin + '/_authoring/state', {headers: {'X-Test-Token': runtime.token}});
    expect(state.status()).toBe(200);
    expect(await state.json()).toEqual({jobs: [], recipients: [], approvals: []});
  } finally {
    page.off('request', countInsert);
    await other.close();
  }
}
