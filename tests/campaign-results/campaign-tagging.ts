import {expect, type Page} from '@playwright/test';
import {json, type Installation} from '../go-live/harness';
import {openPage} from '../support/navigation';

// Only the historical separate greeting is fixture data. All edits use the
// public PATCH, with independent reads of the draft and its audit trail.
export async function campaignTaggingJourney(page: Page, site: Installation, cookie: string,
  {campaignId, revisionId}: {campaignId: string; revisionId: string}, destination: string, tagged: string) {
  const path = '/api/campaign-revisions/' + revisionId;
  const links = (id = revisionId) => site.rows(`SELECT * FROM campaign_revision_links WHERE revision_id = '${id}' ORDER BY sequence`);
  const read = async (id = revisionId) => {
    const rows = await site.rows(`SELECT id, campaign_id, version, name, email_subject, preheader, email_body, email_text, tracking_enabled,
      utm_policy_json, updated_at AS savedAt, state, approved_at,
      (SELECT count(*) FROM lifecycle_audit_entries WHERE entity_id = r.id AND action = 'draft.saved') AS saves
      FROM campaign_revisions r WHERE id = '${id}'`);
    expect(rows).toHaveLength(1);
    const {utm_policy_json, ...row} = rows[0] as {
      name: string; email_body: string; email_text: string; savedAt: number; saves: number; utm_policy_json: string;
    };
    return {...row, policy: JSON.parse(utm_policy_json), links: await links(id)};
  };
  const review = async (url: string) => {
    await openPage(page, site.runtime.url + '/app/campaigns/' + campaignId + '/review');
    const plain = page.locator('.preview-plain-fallback');
    await expect(plain).toContainText('Welcome, reader');
    await expect(plain).toContainText('Garden collection (' + url + ')');
  };
  const panel = page.getByRole('region', {name: 'Web analytics tagging', exact: true});
  const select = panel.getByLabel('Campaign draft', {exact: true});
  const toggle = panel.getByRole('checkbox', {name: "Tag this campaign's links", exact: true});
  const button = panel.getByRole('button', {name: 'Save campaign tagging', exact: true});
  const settings = async () => {
    await openPage(page, site.runtime.url + '/app/settings');
    await select.selectOption(revisionId);
  };
  const submit = async (base: Awaited<ReturnType<typeof read>>, outcome: 'saved' | 'stale' | 'unconfirmed') => {
    await toggle.setChecked(!base.policy.enabled);
    const [reply] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === path),
      button.click(),
    ]);
    expect(reply.status()).toBe(outcome === 'stale' ? 409 : 200);
    const {utmPolicyJson, ...fields} = reply.request().postDataJSON();
    expect(fields).toEqual({savedAt: base.savedAt});
    expect(JSON.parse(utmPolicyJson)).toEqual({...base.policy, enabled: !base.policy.enabled});
    if (outcome === 'saved') {
      await expect(panel.getByRole('status')).toContainText('Campaign tagging saved.');
      expect((await reply.json()).savedAt).toBe((await read()).savedAt);
    } else {
      if (outcome === 'stale') expect(await reply.json()).toMatchObject({error: 'stale_revision'});
      await expect(panel.getByRole('alert')).toContainText(outcome === 'stale' ? 'draft changed' : 'Could not confirm');
      await expect(panel.getByRole('status')).toHaveCount(0);
    }
    await expect(select).toHaveValue(revisionId);
    await expect(button).toBeDisabled();
  };

  await site.runtime.sql(`UPDATE campaign_revisions SET email_text = replace(email_text, 'guest', 'reader') WHERE id = '${revisionId}'`);
  const first = await read(), originalLinks = first.links;
  expect(first).toMatchObject({id: revisionId, campaign_id: campaignId, version: 1, state: 'draft', approved_at: null, tracking_enabled: 1, policy: {enabled: true}});
  expect(originalLinks[0]).toMatchObject({sequence: 1, label: 'Garden collection', destination_url: destination});
  expect(first.email_body).toContain('Welcome, {{displayName | fallback: "guest"}}');
  expect(first.email_text).toContain('Welcome, {{displayName | fallback: "reader"}}');
  // Two letters can have the same name. Switching away discards the pending
  // choice, and the full ID must match the one in the campaign review.
  const other = await json(await site.call('/api/campaigns', {method: 'POST', cookie, body: {}}), 201);
  const otherPath = '/api/campaign-revisions/' + other.revisionId;
  await json(await site.call(otherPath, {method: 'PATCH', cookie, body: {
    name: first.name, emailBody: '<p>Welcome, neighbours.</p><p><a href="https://shop.example.test/map">Map</a></p>',
  }}), 200);
  const neighbour = await read(other.revisionId);
  await settings();
  const choices = select.locator('option');
  await expect(choices).toHaveCount(2);
  expect(new Set(await choices.allTextContents()).size).toBe(2);
  await toggle.uncheck();
  await expect(button).toBeEnabled();
  for (const id of [other.revisionId, revisionId]) {
    await select.selectOption(id);
    await expect(panel.getByText(id, {exact: true})).toBeVisible();
    await expect(toggle).toBeChecked();
    await expect(button).toBeDisabled();
  }
  await submit(first, 'saved');
  expect(await read(other.revisionId)).toEqual(neighbour);
  await review(destination);
  const off = await read();
  expect(off).toEqual({...first, savedAt: expect.any(Number), saves: first.saves + 1, policy: {...first.policy, enabled: false}});
  expect(off.savedAt).toBeGreaterThan(first.savedAt);

  // A policy-only edit and an ordinary copy edit both invalidate the exact
  // time Settings displayed. Neither stale toggle can be silently retried.
  await settings();
  await expect(toggle).not.toBeChecked();
  let current = off;
  for (const change of [{utmPolicyJson: JSON.stringify({...off.policy, source: 'second-editor'})}, {preheader: 'New market hours'}]) {
    await json(await site.call(path, {method: 'PATCH', cookie, body: {savedAt: current.savedAt, ...change}}), 200);
    const newer = await read();
    expect(newer.savedAt).toBeGreaterThan(current.savedAt);
    await submit(current, 'stale');
    await expect(toggle).not.toBeChecked();
    expect(await read()).toEqual(newer);
    current = newer;
  }
  // A real success can arrive after someone else switches tagging back off.
  // The browser must show the newer choice and avoid claiming ours stuck.
  await expect(choices.first()).toHaveAttribute('value', revisionId);
  await page.route(site.runtime.url + path, async route => {
    const delayed = await route.fetch();
    expect(delayed.status()).toBe(200);
    await expect(select).toBeDisabled();
    await expect(toggle).toBeDisabled();
    const {savedAt} = await delayed.json();
    await json(await site.call(path, {method: 'PATCH', cookie, body: {
      savedAt, utmPolicyJson: JSON.stringify(current.policy),
    }}), 200);
    // Move the other letter to the top while the response is still in flight.
    await site.control('/_golive/clock', {advanceMs: 100});
    await json(await site.call(otherPath, {method: 'PATCH', cookie, body: {
      savedAt: neighbour.savedAt, name: 'Neighbourhood map',
    }}), 200);
    await route.fulfill({response: delayed});
  }, {times: 1});
  await submit(current, 'unconfirmed');
  await expect(toggle).not.toBeChecked();
  await expect(choices.first()).toHaveAttribute('value', other.revisionId);
  const moved = await read(other.revisionId);
  expect(moved).toEqual({...neighbour, name: 'Neighbourhood map', savedAt: expect.any(Number), saves: neighbour.saves + 1});
  const restored = await read();
  expect(restored).toEqual({...current, saves: current.saves + 2, savedAt: expect.any(Number)});
  await submit(restored, 'saved');
  await review(tagged);
  const on = await read();
  expect(on).toEqual({...first, savedAt: expect.any(Number), saves: first.saves + 6,
    preheader: 'New market hours', policy: {...first.policy, source: 'second-editor'}});
  expect(on.savedAt).toBeGreaterThan(restored.savedAt);

  // Losing a real write's receipt must not trigger a second save.
  await settings();
  await page.route(site.runtime.url + path, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.fulfill({response, body: '{'});
  }, {times: 1});
  await submit(on, 'unconfirmed');
  await expect(toggle).not.toBeChecked();
  await settings();
  await expect(toggle).not.toBeChecked();
  const recovered = await read();
  expect(recovered).toEqual({...on, savedAt: expect.any(Number), saves: on.saves + 1, policy: {...on.policy, enabled: false}});
  await submit(recovered, 'saved');
  const latest = await read();
  expect(latest).toEqual({...on, savedAt: expect.any(Number), saves: on.saves + 2});

  // Lose the reply entirely after a colleague has also corrected the subject.
  // A fresh choice must use their save time and must leave their words alone.
  const subject = 'Saturday at the garden';
  await page.route(site.runtime.url + path, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const {savedAt} = await response.json();
    await json(await site.call(path, {method: 'PATCH', cookie, body: {savedAt, emailSubject: subject}}), 200);
    await route.abort();
  }, {times: 1});
  await toggle.uncheck();
  await button.click();
  await expect(panel.getByRole('alert')).toContainText('Could not confirm');
  await expect(panel.getByRole('status')).toHaveCount(0);
  await expect(toggle).not.toBeChecked();
  await expect(button).toBeDisabled();
  const corrected = await read();
  expect(corrected).toEqual({...latest, email_subject: subject, policy: {...latest.policy, enabled: false},
    savedAt: expect.any(Number), saves: latest.saves + 2});
  expect(corrected.savedAt).toBeGreaterThan(latest.savedAt);
  // Even an intact 200 and a matching checkbox cannot confirm the same
  // saved revision if another correction has advanced its time.
  const preheader = 'Bring your market bag';
  await page.route(site.runtime.url + path, async route => {
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    const {savedAt} = await response.json();
    await json(await site.call(path, {method: 'PATCH', cookie, body: {savedAt, preheader}}), 200);
    await route.fulfill({response});
  }, {times: 1});
  await submit(corrected, 'unconfirmed');
  await expect(toggle).toBeChecked();
  await review(tagged);
  expect(await read()).toEqual({...latest, email_subject: subject, preheader, savedAt: expect.any(Number), saves: latest.saves + 4});
  expect(await read(other.revisionId)).toEqual(moved);
  expect(await links()).toEqual(originalLinks);
  expect(await json(await site.call('/api/settings/analytics', {cookie}), 200)).toEqual(first.policy);
}
