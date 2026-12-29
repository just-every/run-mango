import { expect, test, type Page, type Request } from '@playwright/test';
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
  const library = '/api/reusable-email-blocks';
  const lantern = await create(library, {name: 'Tide club', block: {html: '<p>Bring a lantern.</p>'}});
  const gate = await create(library, {name: 'Garden gate', block: {html: '<p>Close the gate.</p>'}});
  const original = '<p>Meet on Friday.</p><p>Visit the pier.</p>';
  const correction = original.replace('Friday', 'Saturday');
  const local = original.replace('pier', 'garden');
  const combined = correction.replace('pier', 'garden');
  const footer = '<hr><p>{{physical_address}}</p><p><a href="{{unsubscribe_url}}">Unsubscribe</a></p>';
  const startDraft = async (name: string, emailSubject: string, emailBody: string) => {
    const {campaignId, revisionId} = await create('/api/campaigns', {mode: 'blank'});
    const campaignUrl = origin + '/api/campaigns/' + campaignId;
    const review = campaignUrl + '/review';
    const path = origin + '/app/campaigns/' + campaignId + '/review';
    const setup = await page.request.patch(origin + '/api/campaign-revisions/' + revisionId, {
      headers, data: {name, emailSubject, emailBody},
    });
    expect(setup.status()).toBe(200);
    const initialStamp = (await setup.json()).savedAt;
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
    return {revisionId, review, path, initialStamp, persisted};
  };
  const {revisionId, review, path, initialStamp, persisted} = await startDraft('Tide notes', 'An evening walk', original);
  const button = (tab: Page, name: string) => tab.getByRole('button', {name, exact: true});
  const field = (tab: Page, name: string) => tab.getByRole('textbox', {name, exact: true});
  const body = (tab: Page) => field(tab, 'Email body');
  const insert = button(page, 'Insert reusable block');
  const choose = async (id: string) => {
    await button(page, 'Block builder').click();
    await page.getByLabel('Saved reusable block').selectOption(id);
  };
  const check = page.getByRole('region', {name: 'Check the saved draft'});
  const earlier = page.getByRole('region', {name: 'Earlier edits from this tab'});
  const useSaved = async () => {
    await button(page, 'Use saved draft').click();
    await button(page, 'Replace edits with saved draft').click();
    await expect(check).toHaveCount(0);
  };
  const previews = async (tab: Page, words: string[], updatedAt: string) => {
    const saved = tab.getByRole('region', {name: 'Saved revision previews'});
    const plain = saved.locator('.message-preview--plain');
    await expect(plain.locator('time')).toHaveAttribute('datetime', updatedAt);
    await expect(plain.locator('.preview-plain-text')).toContainText(words.join('\n'));
    const email = saved.frameLocator('iframe[title="Saved email preview"]').locator('body');
    await expect(email).toContainText(words.join(' '), {useInnerText: true});
  };
  // The authoring fixture has one subscriber and one opt-out. Both the
  // checked audience and linked copies must come back on the same review.
  const checkedReaders = async (tab: Page, ids: string[]) => {
    const response = await tab.request.get(review);
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({
      revision: {id: revisionId, state: 'draft', reusableBlockIds: ids},
      steps: [], audience: {candidateCount: 1, eligibleCount: 1, excludedCount: 0},
      audienceChannelCounts: [{channel: 'email', eligibleContactCount: 1, recipientStepCount: 0}],
    });
    await expect(tab.getByLabel('Live audience estimate')).toContainText(/1 candidate.*1 eligible.*0 excluded/);
    const eligible = tab.locator('#saved-audience dl > div').filter({has: tab.getByText('Eligible contacts', {exact: true})});
    await expect(eligible.locator('dd')).toHaveText('1');
  };

  const second = origin + library + '/' + gate.id + '/place';
  let posts = 0;
  const countInsert = (request: Request) => {
    if (request.url() === second && request.method() === 'POST') posts++;
  };
  expect(Date.parse((await persisted(original, [])).updatedAt)).toBe(initialStamp);
  const other = await page.context().newPage();
  try {
    await other.setViewportSize({width: 390, height: 844});
    for (const tab of [page, other]) {
      await openPage(tab, path);
      await button(tab, 'HTML mode').click();
      await expect(body(tab)).toHaveValue(original);
    }
    await body(other).fill(correction);
    await saveFullDraft(other, revisionId);
    await checkedReaders(other, []);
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
    await expect(earlier).toContainText('Visit the garden.');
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
    await expect(earlier).toContainText('Visit the garden.');
    // Reopen in B while A's subject is still unsaved. Both editors see the
    // reconciled paragraphs and one block, with only A's subject pending.
    await reloadPage(other);
    await button(other, 'HTML mode').click();
    await expect(body(other)).toHaveValue(withLantern);
    await expect(field(other, 'Email subject')).toHaveValue(first.emailSubject);
    await previews(other, words, first.updatedAt);
    await saveFullDraft(page, revisionId);
    await expect(earlier).toHaveCount(0);
    const named = await persisted(withLantern, [lantern.id]);
    expect(named.emailSubject).toBe('A moonlit walk');
    await checkedReaders(page, [lantern.id]);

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
    // Inserting a block invalidates the old check. Refreshing it must not
    // write the draft, reinsert a block, or manufacture a delivery step.
    await expect(page.locator('#saved-audience')).toHaveCount(0);
    await button(page, 'Refresh audience and checks').click();
    await expect(page.locator('#saved-audience')).toBeVisible();
    await checkedReaders(page, [lantern.id, gate.id]);
    expect(await persisted(finalHtml, [lantern.id, gate.id], 3)).toEqual(final);
    expect(posts).toBe(1);

    await test.step('keep corrections from both refused inserts until dismissal or a full save', async () => {
      const room = (n: number) => `<p>Room ${n}.</p><p>Tea at two.</p><p>Paper provided.</p>`;
      const letter = await startDraft('Class notes', 'Room directions', room(1));
      for (const tab of [page, other]) {
        await openPage(tab, letter.path);
        await button(tab, 'HTML mode').click();
        await expect(body(tab)).toHaveValue(room(1));
      }
      let stamp = letter.initialStamp;
      for (const n of [2, 3]) {
        // Reapply only the tea correction before the colleague saves Room 3.
        // The scarf is now held solely in the first reference.
        const tea = room(n - 1).replace('two', 'three');
        if (n === 3) await body(page).fill(tea);
        await body(other).fill(room(n));
        await saveFullDraft(other, letter.revisionId);
        const saved = await letter.persisted(room(n), []);
        if (n === 2) await body(page).fill(tea.replace('Paper provided.', 'Bring a scarf.'));
        else await expect(body(page)).toHaveValue(tea);
        await choose(lantern.id);
        const [conflict] = await Promise.all([page.waitForResponse(place), insert.click()]);
        expect(conflict.status()).toBe(409);
        expect(conflict.request().postDataJSON().savedAt).toBe(stamp);
        expect(await conflict.json()).toMatchObject({error: 'stale_revision'});
        await button(page, 'Check saved draft').click();
        await expect(check).toContainText('Room ' + n + '.');
        await expect(check).toContainText('Tea at three.');
        await useSaved();
        await expect(earlier.locator('pre:visible').filter({hasText: 'Bring a scarf.'})).toHaveCount(1);
        await expect(earlier.locator('pre:visible').filter({hasText: 'Tea at three.'})).toHaveCount(n - 1);
        await button(page, 'HTML mode').click();
        await expect(body(page)).toHaveValue(room(n));
        await previews(page, ['Room ' + n + '.', 'Tea at two.', 'Paper provided.'], saved.updatedAt);
        expect(await letter.persisted(room(n), [])).toEqual(saved);
        stamp = Date.parse(saved.updatedAt);
      }
      // Only setup and the two room changes wrote the draft. A clean
      // editor still has unsaved references to protect on navigation.
      expect(await sql(`SELECT count(*) AS saves FROM lifecycle_audit_entries
        WHERE entity_id='${letter.revisionId}' AND action='draft.saved'`)).toEqual([{saves: 3}]);
      await page.getByRole('link', {name: 'Back to campaigns'}).click();
      await button(page, 'Keep editing').click();
      await button(page, 'Dismiss copy 2').click();
      await expect(earlier).toContainText('Bring a scarf.');
      await expect(earlier.locator('pre:visible').filter({hasText: 'Tea at three.'})).toHaveCount(1);
      const reconciled = room(3).replace('two', 'three').replace('Paper provided.', 'Bring a scarf.');
      await body(page).fill(reconciled);
      await saveFullDraft(page, letter.revisionId);
      await expect(earlier).toHaveCount(0);
      const saved = await letter.persisted(reconciled, []);
      await previews(page, ['Room 3.', 'Tea at three.', 'Bring a scarf.'], saved.updatedAt);
    });

    await test.step('a reusable paragraph starts a new line after loose text', async () => {
      const room = 'Room 3', note = 'Carry the amber kite.';
      const kite = await create(library, {name: 'Kite', block: {html: `<p>${note}</p>`}});
      const letter = await startDraft('Kite club', 'Where to meet', '');
      await openPage(page, letter.path);
      await body(page).click();
      await page.keyboard.insertText(room);
      await saveFullDraft(page, letter.revisionId);
      await choose(kite.id);
      const [placed] = await Promise.all([page.waitForResponse(origin + library + '/' + kite.id + '/place'), insert.click()]);
      expect(placed.status()).toBe(200);
      const saved = await letter.persisted(room + kite.block.html, [kite.id], 1);
      const preview = page.getByRole('region', {name: 'Saved revision previews'});
      const html = preview.frameLocator('iframe[title="Saved email preview"]').locator('body');
      const plain = preview.locator('.message-preview--plain .preview-plain-text');
      await expect(html).toContainText(note, {useInnerText: true});
      // String assertions collapse whitespace. Compare actual lines in both parts.
      expect((await html.innerText()).split(/\n+/).slice(0, 2)).toEqual([room, note]);
      expect(saved.emailText.split('\n').slice(0, 2)).toEqual([room, note]);
      expect((await plain.innerText()).split('\n').slice(0, 2)).toEqual([room, note]);
      await reloadPage(page);
      await previews(page, [room, note], saved.updatedAt);

      // Arrange a draft saved by the previous converter. Reopening must show
      // its original text, while a deliberate full save can update it.
      await sql(`UPDATE campaign_revisions SET email_text=replace(email_text,'${room}' || char(10),'${room}')
        WHERE id='${letter.revisionId}'`);
      await reloadPage(page);
      await expect(plain).toContainText(room + note);
      await button(page, 'HTML mode').click();
      const directions = '<div>Meet <strong>upstairs</strong> or <a href="mailto:kites@example.test">write</a> today.'
        + '<h2>Doors</h2>Turn<blockquote>Left</blockquote>Pack<ul><li>Hat</li><li>Water</li></ul>'
        + 'Times<table><tbody><tr><th>Tue</th><td>3 pm</td></tr>\n<tr><th>Wed</th>\n<td>4 pm</td></tr></tbody></table>'
        + room + '</div>';
      const lines = ['Meet upstairs or write (mailto:kites@example.test) today.', 'Doors', 'Turn', 'Left',
        'Pack', 'Hat', 'Water', 'Times', 'Tue 3 pm', 'Wed 4 pm', room, note];
      await body(page).fill(directions + kite.block.html);
      await expect(field(page, 'Plain-text email')).toHaveValue(lines.join('\n'));
      await saveFullDraft(page, letter.revisionId);
      const edited = await letter.persisted(directions + kite.block.html, [kite.id], 1);
      expect(edited.emailText.split('\n').slice(0, lines.length)).toEqual(lines);
      await reloadPage(page);
      expect((await plain.innerText()).split('\n').slice(0, lines.length)).toEqual(lines);
    });

    await test.step('a full save moves the existing links with the paragraphs', async () => {
      const title = '<p>Supplies.</p>';
      const supplies = await startDraft('Packing list', 'What to pack', title);
      const lamp = await create(library, {name: 'Lamp', block: {html: '<p>Lamp.</p>'}});
      const rope = await create(library, {name: 'Rope', block: {html: '<p>Rope.</p>'}});
      for (const source of [lamp, rope]) {
        const placed = await page.request.post(origin + library + '/' + source.id + '/place', {
          headers, data: {target: {kind: 'campaign', id: supplies.revisionId}, version: source.version},
        });
        expect(placed.status()).toBe(200);
      }
      const oldHtml = title + lamp.block.html + rope.block.html;
      const previous = await supplies.persisted(oldHtml, [lamp.id, rope.id], 1);
      const links = () => sql(`SELECT id,block_id,block_json FROM reusable_email_block_placements
        WHERE target_kind='campaign' AND target_id='${supplies.revisionId}' ORDER BY position`);
      const originalLinks = await links() as unknown[];
      await openPage(page, supplies.path);
      await button(page, 'Block builder').click();
      await button(page, 'Move block 3 up').click();
      const patch = origin + '/api/campaign-revisions/' + supplies.revisionId + '?review=true';
      const [reply] = await Promise.all([page.waitForResponse(patch), saveFullDraft(page, supplies.revisionId)]);
      const movedHtml = title + rope.block.html + lamp.block.html;
      const moved = await supplies.persisted(movedHtml, [rope.id, lamp.id], 1);
      expect((await reply.json()).review.revision).toEqual(moved);
      expect(await links()).toEqual(originalLinks.toReversed());
      // A later stale full save must not put the placements back.
      const stale = await page.request.patch(patch, {
        headers, data: {savedAt: Date.parse(previous.updatedAt), emailBody: oldHtml},
      });
      expect(stale.status()).toBe(409);
      expect(await stale.json()).toMatchObject({error: 'stale_revision'});
      await reloadPage(page);
      await button(page, 'HTML mode').click();
      await expect(body(page)).toHaveValue(movedHtml);
      await previews(page, ['Supplies.', 'Rope.', 'Lamp.'], moved.updatedAt);
      expect(await supplies.persisted(movedHtml, [rope.id, lamp.id], 1)).toEqual(moved);
    });

    const state = await page.request.get(origin + '/_authoring/state', {headers: {'X-Test-Token': runtime.token}});
    expect(state.status()).toBe(200);
    expect(await state.json()).toEqual({jobs: [], recipients: [], approvals: []});
  } finally {
    page.off('request', countInsert);
    await other.close();
  }
}
