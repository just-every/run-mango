import {expect, type Page} from '@playwright/test';
import type {CampaignCollection, CampaignDetail} from '../../src/core/app/client/lib/types';
import {hydrated, openPage, reloadPage} from '../support/navigation';
import {saveFullDraft} from '../support/save-full-draft';

// Only delay or drop traffic at the browser. A real save must win or lose in
// D1, even when both editors send a valid composition for the same revision.
export async function competingDraftJourney(page: Page, origin: string, sql: (query: string) => Promise<unknown>) {
  const button = (tab: Page, name: string) => tab.getByRole('button', {name, exact: true});
  const field = (tab: Page, name: string) => tab.getByRole('textbox', {name, exact: true});
  const drafts = async () => {
    const result = await page.request.get(origin + '/api/campaigns?state=draft');
    expect(result.status()).toBe(200);
    return (await result.json() as CampaignCollection).campaigns;
  };
  const before = new Set((await drafts()).map(row => row.id));
  await openPage(page, origin + '/app/campaigns');
  await button(page, 'New campaign').click();
  await page.route(origin + '/api/campaigns', async route => {
    expect((await route.fetch()).status()).toBe(201);
    await route.abort();
  }, {times: 1});
  await button(page, 'Blank newsletter').click();
  await button(page, 'Check saved drafts').click();
  const added = (await drafts()).filter(row => !before.has(row.id));
  expect(added).toHaveLength(1);
  const {id, activeRevisionId: revisionId} = added[0];
  if (!revisionId) throw new Error('The interrupted start did not leave an active draft.');
  const path = origin + '/app/campaigns/' + id + '/review';
  const api = origin + '/api/campaigns/' + id;
  const patch = origin + '/api/campaign-revisions/' + revisionId + '?review=true';
  const recovery = page.getByRole('region', {name: 'Find your draft'});
  await recovery.getByRole('link', {name: /Untitled campaign/}).click();
  await page.waitForURL(path);
  await hydrated(page);
  expect((await drafts()).filter(row => !before.has(row.id))).toHaveLength(1);

  const read = async () => {
    const result = await page.request.get(api);
    expect(result.status()).toBe(200);
    const {revision} = await result.json() as CampaignDetail;
    expect(revision).toMatchObject({id: revisionId, campaignId: id, state: 'draft'});
    return revision!;
  };
  const persisted = async (saves: number) => {
    const revision = await read();
    expect(await sql(`SELECT id,version,name,email_subject,preheader,email_body,email_text,utm_policy_json,updated_at,
      (SELECT count(*) FROM lifecycle_audit_entries WHERE entity_id=r.id AND action='draft.saved') AS saves
      FROM campaign_revisions r WHERE campaign_id='${id}'`)).toEqual([{
      id: revisionId, version: 1, name: revision.name, email_subject: revision.emailSubject, preheader: revision.preheader,
      email_body: revision.emailBody, email_text: revision.emailText, utm_policy_json: revision.utmPolicyJson,
      updated_at: Date.parse(revision.updatedAt), saves,
    }]);
    return revision;
  };
  const gate = (room: string, greeting = 'visitor') =>
    `<p>Welcome, {{displayName | fallback: "${greeting}"}}</p><p>Use the ${room} gate.</p>`;
  const check = page.getByRole('region', {name: 'Check the saved draft'});
  const useSaved = async () => {
    await button(page, 'Use saved draft').click();
    await button(page, 'Replace edits with saved draft').click();
  };
  const submit = async (tab: Page) => {
    const [answer] = await Promise.all([
      tab.waitForResponse(response => response.url() === patch && response.request().method() === 'PATCH'),
      field(tab, 'Email subject').press('Enter'),
    ]);
    return answer.status();
  };
  await field(page, 'Campaign name').fill('Clay room pass');
  await field(page, 'Email subject').fill('Gate directions');
  await field(page, 'Email preheader').fill('Sunday class');
  await button(page, 'HTML mode').click();
  await field(page, 'Email body').fill(gate('west'));
  await saveFullDraft(page, revisionId);
  const other = await page.context().newPage();
  try {
    // This one never reaches Mango. A read alone cannot re-enable a retry.
    await page.route(patch, route => route.abort(), {times: 1});
    await field(page, 'Email subject').fill('Sunday directions');
    await button(page, 'Save changes').click();
    await button(page, 'Check saved draft').click();
    await expect(button(page, 'Continue with my edits')).toBeVisible();
    await expect(button(page, 'Save full draft')).toBeDisabled();
    await button(page, 'Continue with my edits').click();
    await expect(button(page, 'Save changes')).toBeEnabled();
    expect((await read()).emailSubject).toBe('Gate directions');

    await page.route(patch, async route => {
      expect((await route.fetch()).status()).toBe(200);
      await route.abort();
    }, {times: 1});
    await button(page, 'Save changes').click();
    await button(page, 'Check saved draft').click();
    await expect(check).toContainText('Sunday directions');
    await expect(button(page, 'Save full draft')).toBeDisabled();
    const west = await persisted(2);
    expect(west.emailSubject).toBe('Sunday directions');
    expect(west.emailBody).toContain(gate('west'));
    await openPage(other, path);
    await button(other, 'HTML mode').click();
    await field(other, 'Email body').fill(gate('east'));
    await saveFullDraft(other, revisionId);
    const east = await read();
    expect(east.emailBody).toContain(gate('east'));
    expect(Date.parse(east.updatedAt)).toBeGreaterThan(Date.parse(west.updatedAt));

    await useSaved();
    await expect(check).toContainText('east gate');
    await expect(check).toContainText('west gate');
    await expect(field(page, 'Email body')).toHaveValue(gate('west'));
    await expect(button(page, 'Save changes')).toBeDisabled();
    await expect(button(page, 'Save full draft')).toBeDisabled();
    await field(page, 'Email subject').press('Enter');
    expect(await persisted(3)).toEqual(east);

    // Even the confirmation read can be in flight when the other tab saves.
    await page.route(api + '/review', async route => {
      const delayed = await route.fetch();
      await field(other, 'Email preheader').fill('Bring an apron');
      await saveFullDraft(other, revisionId);
      await route.fulfill({response: delayed});
    }, {times: 1});
    await useSaved();
    await expect(check).toContainText('Bring an apron');
    await expect(field(page, 'Email preheader')).toHaveValue('Sunday class');
    await page.route(api + '/review', route => route.abort(), {times: 1});
    await useSaved();
    await expect(check.getByRole('alert').filter({hasText: /couldn’t read/i})).toBeVisible();
    await expect(button(page, 'Save full draft')).toBeDisabled();
    await button(page, 'Check again').click();
    await useSaved();
    await expect(field(page, 'Email body')).toHaveValue(gate('east'));
    await expect(field(page, 'Email preheader')).toHaveValue('Bring an apron');
    await expect(page.getByRole('region', {name: 'Earlier edits from this tab'})).toContainText('west gate');
    await expect(button(page, 'Save full draft')).toBeDisabled();
    expect((await read()).emailBody).toBe(east.emailBody);

    await field(page, 'Email subject').fill('Sunday at the east gate');
    expect(await submit(page)).toBe(200);
    await expect(page.getByRole('status').filter({hasText: 'Draft saved.'})).toBeVisible();
    await field(other, 'Email subject').fill('An older edit');
    expect(await submit(other)).toBe(409);
    await expect(field(other, 'Email subject')).toHaveValue('An older edit');
    await button(other, 'Check saved draft').click();
    await expect(other.getByRole('region', {name: 'Check the saved draft'})).toContainText('Sunday at the east gate');
    const corrected = await persisted(5);
    expect(corrected.emailSubject).toBe('Sunday at the east gate');
    expect(corrected.preheader).toBe('Bring an apron');
    expect(corrected.emailText).toContain('east gate');
  } finally {
    await other.close();
  }

  // A real 200 can arrive after someone has already saved over it.
  const headers = {Origin: origin};
  const write = (data: object) => page.request.patch(patch, {headers, data});
  await page.route(patch, async route => {
    const delayed = await route.fetch();
    expect(delayed.status()).toBe(200);
    const {savedAt} = await delayed.json();
    expect((await write({savedAt, emailBody: gate('north')})).status()).toBe(200);
    await route.fulfill({response: delayed});
  }, {times: 1});
  await field(page, 'Email subject').fill('Follow the signs');
  await button(page, 'Save full draft').click();
  await expect(check).toContainText('north gate');
  await expect(check).toContainText('east gate');
  await expect(page.getByRole('status').filter({hasText: 'Draft saved.'})).toHaveCount(0);
  await useSaved();
  await expect(field(page, 'Plain-text email')).toHaveValue(/north gate/);
  const savedAt = Date.parse((await read()).updatedAt);
  expect((await write({emailSubject: 'Missing stamp'})).status()).toBe(409);
  expect((await write({emailSubject: 'Malformed stamp', savedAt: String(savedAt)})).status()).toBe(400);
  const rival = await page.context().newPage();
  const subjects = ['Blue sign', 'Red sign'];
  let winningSubject: string;
  try {
    await openPage(rival, path);
    const tabs = [page, rival];
    for (const [index, tab] of tabs.entries()) {
      await field(tab, 'Email subject').fill(subjects[index]);
      await field(tab, 'Email preheader').fill('Find the ' + subjects[index]);
    }
    const statuses = await Promise.all(tabs.map(submit));
    expect([...statuses].sort()).toEqual([200, 409]);
    const won = statuses.indexOf(200);
    winningSubject = subjects[won];
    await expect(tabs[won].getByRole('status').filter({hasText: 'Draft saved.'})).toBeVisible();
    const lost = statuses.indexOf(409);
    await button(tabs[lost], 'Check saved draft').click();
    const comparison = tabs[lost].getByRole('region', {name: 'Check the saved draft'});
    for (const subject of subjects) await expect(comparison).toContainText(subject);
    await expect(field(tabs[lost], 'Email subject')).toHaveValue(subjects[lost]);
    await expect(button(tabs[lost], 'Save full draft')).toBeDisabled();
    if (tabs[lost] === page) {
      await useSaved();
      await expect(field(page, 'Email subject')).toHaveValue(winningSubject);
    }
  } finally {
    await rival.close();
  }
  const winner = await persisted(8);
  expect(winner.emailSubject).toBe(winningSubject);
  expect(winner.preheader).toBe('Find the ' + winningSubject);

  // Only fixture arrangement uses SQL to give a historical draft separate
  // wording. All corrections go through the editor and its native PATCH.
  await sql(`UPDATE campaign_revisions SET email_text=replace(email_text,'visitor','guest') WHERE id='${revisionId}'`);
  await reloadPage(page);
  await expect(page.locator('.preview-plain-fallback')).toContainText('Welcome, guest');
  await field(page, 'Email subject').fill('North gate class');
  await field(page, 'Email subject').press('Enter');
  const dialog = page.getByRole('alertdialog', {name: 'Replace separate plain text?'});
  await expect(dialog).toContainText('guest');
  await expect(dialog).toContainText('visitor');
  await page.keyboard.press('Escape');
  await button(page, 'Save changes').click();
  await button(page, 'Keep editing').click();
  expect((await write({savedAt: Date.parse(winner.updatedAt), emailSubject: 'Unchecked replacement'})).status()).toBe(409);
  const separate = await persisted(8);
  expect(separate.emailSubject).toBe(winner.emailSubject);
  expect(separate.emailText).toContain('guest');
  await button(page, 'HTML mode').click();
  await field(page, 'Email body').fill(gate('north', 'guest'));
  await saveFullDraft(page, revisionId);
  await reloadPage(page);
  const final = await persisted(9);
  expect(final.emailSubject).toBe('North gate class');
  expect(final.emailText).toBe(separate.emailText);
  expect(final.emailBody).toContain(gate('north', 'guest'));
  await expect(page.locator('.preview-plain-fallback')).toContainText('Welcome, guest');

  // Explicitly choose the body's greeting this time, then lose the reply.
  // The choice only applies to the copy shown, even if it is replayed.
  await sql(`UPDATE campaign_revisions SET email_text=replace(email_text,'guest','reader') WHERE id='${revisionId}'`);
  await reloadPage(page);
  await field(page, 'Email preheader').fill('Meet by the kiln');
  await button(page, 'Save full draft').click();
  await expect(dialog).toContainText('reader');
  await expect(dialog).toContainText('guest');
  const choice = {savedAt: Date.parse(final.updatedAt), replacePlainText: true};
  await page.route(patch, async route => {
    expect(route.request().postDataJSON()).toMatchObject(choice);
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.fulfill({response, body: '{"revision":'});
  }, {times: 1});
  await button(page, 'Replace plain text and save').press('Enter');
  await button(page, 'Check saved draft').click();
  await expect(check).toContainText('reader');
  await expect(check).toContainText('guest');
  await useSaved();
  await expect(page.getByRole('region', {name: 'Earlier edits from this tab'})).toContainText('reader');
  await expect(button(page, 'Save full draft')).toBeDisabled();
  expect((await write({...choice, emailSubject: 'Stale confirmation'})).status()).toBe(409);
  const confirmed = await persisted(10);
  expect(confirmed.preheader).toBe('Meet by the kiln');
  expect(confirmed.emailSubject).toBe(final.emailSubject);
  expect(confirmed.emailText).toBe(final.emailText);

  // A partial caller need not resubmit the body to correct a subject or
  // change tagging. Old clients can omit the stamp, but cannot supply raw
  // plain text or quietly replace a separate greeting with a new body.
  const partial = (data: object) => page.request.patch(origin + '/api/campaign-revisions/' + revisionId, {headers, data});
  await sql(`UPDATE campaign_revisions SET email_text=replace(email_text,'guest','reader') WHERE id='${revisionId}'`);
  const reader = confirmed.emailText.replace('guest', 'reader');
  expect((await partial({emailSubject: 'New class time'})).status()).toBe(200);
  const renamed = await persisted(11);
  expect(renamed).toMatchObject({emailSubject: 'New class time', emailBody: confirmed.emailBody, emailText: reader});

  // Two valid tagging writes against the same save time have one winner.
  const initialPolicy = JSON.parse(renamed.utmPolicyJson!);
  const policies = ['studio', 'kiln'].map(source => JSON.stringify({...initialPolicy, source}));
  const answers = await Promise.all(policies.map(utmPolicyJson => partial({savedAt: Date.parse(renamed.updatedAt), utmPolicyJson})));
  expect(answers.map(answer => answer.status()).sort()).toEqual([200, 409]);
  const tagged = await persisted(12);
  expect(tagged.utmPolicyJson).toBe(policies[answers.findIndex(answer => answer.status() === 200)]);
  expect((await answers.find(answer => answer.status() === 200)!.json()).savedAt).toBe(Date.parse(tagged.updatedAt));
  expect(await answers.find(answer => answer.status() === 409)!.json()).toMatchObject({error: 'stale_revision'});
  expect(tagged.emailText).toBe(reader);

  // Historical HTML spelling can settle without changing the source words.
  // An unstamped writer can still overwrite the policy it supplies.
  await sql(`UPDATE campaign_revisions SET email_body=replace(email_body,'<p>Welcome','<P>Welcome') WHERE id='${revisionId}'`);
  const policy = JSON.stringify({...initialPolicy, enabled: false});
  expect((await partial({utmPolicyJson: policy})).status()).toBe(200);
  const untagged = await persisted(13);
  expect(untagged).toMatchObject({utmPolicyJson: policy, emailBody: confirmed.emailBody, emailText: reader});
  const stamp = Date.parse(untagged.updatedAt);
  const link = {label: 'Class map', destinationUrl: 'https://shop.example.test/map'};
  for (const change of [{emailBody: gate('south')}, {links: [link], savedAt: stamp}]) {
    const denied = await partial(change);
    expect(denied.status()).toBe(409);
    expect(await denied.json()).toMatchObject({error: 'separate_plain_text'});
  }
  expect((await partial({replacePlainText: true, emailBody: gate('south')})).status()).toBe(409);
  expect(await persisted(13)).toEqual(untagged);
  const replace = {savedAt: stamp, replacePlainText: true, emailBody: gate('south'), emailText: 'Ignored caller text'};
  expect((await partial(replace)).status()).toBe(200);
  expect((await partial(replace)).status()).toBe(409);
  expect((await partial({links: [link]})).status()).toBe(200);
  await reloadPage(page);
  await expect(page.locator('.preview-plain-fallback')).toContainText('Welcome, visitor');
  const generated = await persisted(15);
  expect(generated.emailBody).toContain(gate('south'));
  expect(generated.emailText).toBe('Welcome, {{displayName | fallback: "visitor"}}\nUse the south gate.\nClass map (https://shop.example.test/map)\n\n{{physical_address}}\nUnsubscribe ({{unsubscribe_url}})');
  expect(generated.utmPolicyJson).toBe(policy);

  // A change in Settings invalidates the open editor even when all the
  // words match. Reapply only the subject on the newly loaded draft.
  const destinations = () => sql(`SELECT label,destination_url AS destinationUrl FROM campaign_revision_links
    WHERE revision_id='${revisionId}' ORDER BY sequence`);
  expect(await destinations()).toEqual([link]);
  const subject = 'South gate class';
  await field(page, 'Email subject').fill(subject);
  const workshop = JSON.stringify({...initialPolicy, enabled: true, source: 'workshop'});
  expect((await partial({savedAt: Date.parse(generated.updatedAt), utmPolicyJson: workshop})).status()).toBe(200);
  const changed = await persisted(16);
  expect(changed).toMatchObject({utmPolicyJson: workshop, emailBody: generated.emailBody, emailText: generated.emailText});
  expect(await submit(page)).toBe(409);
  await button(page, 'Check saved draft').click();
  await expect(check).toContainText(subject);
  await useSaved();
  await expect(field(page, 'Email subject')).toHaveValue(generated.emailSubject);
  await expect(page.getByRole('region', {name: 'Earlier edits from this tab'})).toContainText(subject);
  expect(await persisted(16)).toEqual(changed);
  await field(page, 'Email subject').fill(subject);
  await saveFullDraft(page, revisionId);
  const reconciled = await persisted(17);
  expect(reconciled).toMatchObject({emailSubject: subject, utmPolicyJson: workshop,
    emailBody: generated.emailBody, emailText: generated.emailText});
  expect(Date.parse(reconciled.updatedAt)).toBeGreaterThan(Date.parse(changed.updatedAt));
  expect(await destinations()).toEqual([link]);
  await expect(page.locator('.preview-plain-fallback')).toContainText('utm_source=workshop');

  // Removing a destination must survive another metadata edit. The label
  // stays in the letter as ordinary words, with no URL in either part.
  await button(page, 'Remove link 1').click();
  await saveFullDraft(page, revisionId);
  const removed = await persisted(18);
  expect(removed.emailBody).toContain('<p>Class map</p>');
  expect(removed.emailBody).not.toContain(link.destinationUrl);
  expect(removed.emailText).toBe(generated.emailText.replace(' (' + link.destinationUrl + ')', ''));
  expect(removed.utmPolicyJson).toBe(workshop);
  expect(await destinations()).toEqual([]);
  expect((await partial({savedAt: Date.parse(removed.updatedAt), utmPolicyJson: policy})).status()).toBe(200);
  await reloadPage(page);
  await expect(page.locator('.preview-plain-fallback')).not.toContainText(link.destinationUrl);
  expect(await persisted(19)).toMatchObject({emailSubject: subject, emailBody: removed.emailBody,
    emailText: removed.emailText, utmPolicyJson: policy});
  expect(await destinations()).toEqual([]);

  // A supplied body replaces its old anchors even if the caller omits links.
  expect((await partial({links: [link]})).status()).toBe(200);
  expect(await destinations()).toEqual([link]);
  expect((await partial({emailBody: gate('east')})).status()).toBe(200);
  const replaced = await persisted(21);
  expect(replaced.emailBody).toContain(gate('east'));
  expect(replaced.emailBody).not.toContain(link.destinationUrl);
  expect(replaced.emailText).not.toContain(link.destinationUrl);
  expect(await destinations()).toEqual([]);
}
