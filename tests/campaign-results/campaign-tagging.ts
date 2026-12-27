import {expect, type Page} from '@playwright/test';
import {json, type Installation} from '../go-live/harness';
import {openPage} from '../support/navigation';

// Only the historical separate greeting is fixture data. All edits use the
// public PATCH, with independent reads of the draft and its audit trail.
export async function campaignTaggingJourney(page: Page, site: Installation, cookie: string,
  {campaignId, revisionId}: {campaignId: string; revisionId: string}, destination: string, tagged: string) {
  const path = '/api/campaign-revisions/' + revisionId;
  const read = async () => {
    const rows = await site.rows(`SELECT id, name, email_subject, preheader, email_body, email_text, tracking_enabled,
      utm_policy_json, updated_at AS savedAt, state, approved_at,
      (SELECT count(*) FROM lifecycle_audit_entries WHERE entity_id = r.id AND action = 'draft.saved') AS saves
      FROM campaign_revisions r WHERE id = '${revisionId}'`);
    expect(rows).toHaveLength(1);
    const {utm_policy_json, ...row} = rows[0] as {
      email_body: string; email_text: string; savedAt: number; saves: number; utm_policy_json: string;
    };
    return {...row, policy: JSON.parse(utm_policy_json)};
  };
  const links = () => site.rows(`SELECT * FROM campaign_revision_links WHERE revision_id = '${revisionId}' ORDER BY sequence`);
  const review = async (url: string) => {
    await openPage(page, site.runtime.url + '/app/campaigns/' + campaignId + '/review');
    const plain = page.locator('.preview-plain-fallback');
    await expect(plain).toContainText('Welcome, reader');
    await expect(plain).toContainText('Garden collection (' + url + ')');
  };
  const panel = page.getByRole('region', {name: 'Web analytics tagging', exact: true});
  const toggle = panel.getByRole('checkbox', {name: "Tag this campaign's links", exact: true});
  const button = panel.getByRole('button', {name: 'Save campaign tagging', exact: true});
  const settings = async () => {
    await openPage(page, site.runtime.url + '/app/settings');
    await panel.getByLabel('Campaign draft', {exact: true}).selectOption(revisionId);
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
    } else {
      if (outcome === 'stale') expect(await reply.json()).toMatchObject({error: 'stale_revision'});
      await expect(panel.getByRole('alert')).toContainText(outcome === 'stale' ? 'draft changed' : 'Could not confirm');
      await expect(panel.getByRole('status')).toHaveCount(0);
    }
    await expect(button).toBeDisabled();
  };

  await site.runtime.sql(`UPDATE campaign_revisions SET email_text = replace(email_text, 'guest', 'reader') WHERE id = '${revisionId}'`);
  const first = await read(), originalLinks = await links();
  expect(first).toMatchObject({state: 'draft', approved_at: null, tracking_enabled: 1, policy: {enabled: true}});
  expect(first.email_body).toContain('Welcome, {{displayName | fallback: "guest"}}');
  expect(first.email_text).toContain('Welcome, {{displayName | fallback: "reader"}}');
  await settings();
  await submit(first, 'saved');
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
  await page.route(site.runtime.url + path, async route => {
    const delayed = await route.fetch();
    expect(delayed.status()).toBe(200);
    const {savedAt} = await delayed.json();
    await json(await site.call(path, {method: 'PATCH', cookie, body: {
      savedAt, utmPolicyJson: JSON.stringify(current.policy),
    }}), 200);
    await route.fulfill({response: delayed});
  }, {times: 1});
  await submit(current, 'unconfirmed');
  await expect(toggle).not.toBeChecked();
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
  expect(await read()).toEqual({...on, savedAt: expect.any(Number), saves: on.saves + 2});
  expect(await links()).toEqual(originalLinks);
  expect(await json(await site.call('/api/settings/analytics', {cookie}), 200)).toEqual(first.policy);
}
