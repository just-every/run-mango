import { expect, test, type Page } from '@playwright/test';
import { json, type Installation } from '../go-live/harness';
import { expectNoSeriousAxeViolations } from '../newsletter-ui/browser-checks';
import { openPage } from '../support/navigation';
import { consentEvidence } from './support';

const previewPath = '/api/audience/import-preview', header = 'email,status,subscribed_at';
const at = (name: string) => `${name}.answers@example.test`;
const exported = (day: string) => `garden-readers-${day}.csv`;
const listed = (...names: string[]) => [header, ...names.map(name => `${at(name)},active,${new Date(Date.now() - 86_400_000).toISOString()}`)].join('\n');

/** One list exported every month: a no keeps its people unmailed, and the last answers are offered, never given. */
export async function lastAnswers(page: Page, site: Installation, cookie: string, other: { site: Installation; cookie: string }) {
  const questions = page.getByRole('region', { name: 'Source-held consent' }), offer = questions.getByRole('group', { name: /^Your last answers/ });
  const status = async (name: string) => (await site.rows(`SELECT email_status FROM contacts WHERE email='${at(name)}'`))[0]?.email_status;
  const newest = async () => (await site.rows("SELECT id,answers_json,created_at FROM consent_attestations WHERE source_key LIKE 'beehiiv:%' ORDER BY rowid DESC LIMIT 1"))[0];
  const preview = async () => {
    const done = page.waitForResponse(response => response.url().endsWith(previewPath) && response.request().method() === 'POST');
    await page.getByRole('button', { name: 'Preview import', exact: true }).click();
    const response = await done;
    expect(response.status(), await response.text()).toBe(200);
    await expect(questions).toBeVisible();
    return response.json();
  };
  const choose = async (day: string, ...names: string[]) => {
    await openPage(page, site.runtime.url + '/app/audience/import');
    const picker = page.getByLabel('Choose CSV files', { exact: true });
    await expect(picker).toBeEnabled();
    await picker.setInputFiles({ name: exported(day), mimeType: 'text/csv', buffer: Buffer.from(listed(...names)) });
    await page.getByRole('combobox', { name: 'Preset for ' + exported(day), exact: true }).selectOption('beehiiv');
    return preview();
  };
  const details = async () => {
    for (const [label, value] of [['Brand or legal sender', consentEvidence.brandOrLegalSender], ['Disclosed frequency', consentEvidence.frequencyDisclosure], ['Destination jurisdiction', consentEvidence.destinationJurisdiction],
      ['Consent version', consentEvidence.consentVersion], ['Original consent text', consentEvidence.consentText]]) await page.getByRole('textbox', { name: new RegExp('^' + label) }).fill(value);
    await page.getByRole('combobox', { name: 'Message category', exact: true }).selectOption(consentEvidence.messageCategory);
  };
  const yes = questions.getByRole('radio', { name: 'I attest', exact: true }), sourceName = questions.getByLabel(/^Type the source name to confirm/);
  const start = async (name: string) => {
    await page.getByRole('button', { name: 'Start import', exact: true }).click();
    await expect.poll(() => status(name), { timeout: 60_000 }).toBeTruthy();
    await expect(page.getByRole('button', { name: 'Import started', exact: true })).toBeVisible();
  };

  // November: the owner knows one statement is not true, and says so.
  expect((await choose('2026-11-01', 'ana')).attestationSources[0].last).toBeUndefined();
  await expect(offer).toHaveCount(0);
  await details();
  for (const radio of await yes.all()) await radio.check();
  await questions.getByRole('group', { name: /not purchased/ }).getByRole('radio', { name: 'No', exact: true }).check();
  await sourceName.fill(`beehiiv — ${exported('2026-11-01')}`);
  expect((await preview()).rows[0]).toMatchObject({ status: 'non-subscribed', warnings: expect.arrayContaining(['attestation-answered-no']) });
  await expect(questions).toContainText('You answered no, so this file subscribes nobody. As the answers stand, 1 of the 1 person this file calls subscribed gets no mail.');
  await start('ana');
  expect(await status('ana')).toBe('non-subscribed');
  expect(JSON.parse((await newest()).answers_json)).toMatchObject({ brand: 'yes', notPurchased: 'no' });

  // December: the no is shown with its date and is still nobody's answer for this file. The owner answers anew.
  await choose('2026-12-01', 'ben');
  await expect(offer.getByRole('listitem').filter({ hasText: 'not purchased' })).toHaveText('This list was not purchased, rented or scraped. No');
  await expect(offer.locator('time')).toHaveAttribute('datetime', new Date((await newest()).created_at).toISOString());
  await expect(questions.getByRole('radio', { checked: true })).toHaveCount(0);
  await details();
  for (const radio of await yes.all()) await radio.check();
  await sourceName.fill(`beehiiv — ${exported('2026-12-01')}`);
  await preview();
  await start('ben');
  expect(await status('ben')).toBe('subscribed');

  // January: offered, not chosen. Nobody counts until the owner takes the answers over and names the file.
  const seen = await choose('2027-01-01', 'cara');
  expect(seen).toMatchObject({ rows: [{ status: 'non-subscribed' }], attestationSources: [{ accepted: false, reason: 'attestation-missing', last: { at: (await newest()).created_at, answers: { notPurchased: 'yes' } } }] });
  await expect(questions.getByRole('radio', { checked: true })).toHaveCount(0);
  const brand = page.getByRole('textbox', { name: 'Brand or legal sender', exact: true }), use = offer.getByRole('button', { name: 'Use these answers', exact: true });
  await expect(brand).toHaveValue('');
  // Answers about one sender are not answers about another.
  await brand.fill('Another company');
  await expect(use).toHaveCount(0);
  await expect(offer).toContainText('these answers do not fit');
  await brand.fill('');
  await use.focus();
  await page.keyboard.press('Enter');
  await expect(offer.getByRole('status')).toHaveText('The answers below are the same as these.');
  await expect(use).toBeFocused();
  await expect(brand).toHaveValue(consentEvidence.brandOrLegalSender);
  for (const radio of await yes.all()) await expect(radio).toBeChecked();
  await expect(sourceName).toHaveValue('');
  await expect(questions.getByLabel(/^Export creation time/)).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Start import', exact: true })).toBeDisabled();
  await questions.screenshot({ path: test.info().outputPath('last-answers.png') });
  await expectNoSeriousAxeViolations(page, 'last-answers');
  expect((await preview()).rows[0]).toMatchObject({ status: 'non-subscribed', warnings: expect.arrayContaining(['attestation-source-name-mismatch']) });
  await sourceName.fill(`beehiiv — ${exported('2027-01-01')}`);
  expect((await preview()).rows[0].status).toBe('subscribed');
  await start('cara');
  expect(await status('cara')).toBe('subscribed');

  // A reviewed import the owner does not want is withdrawn: what was kept of it goes, and it cannot start.
  const kept = async (fingerprint: string) => (await site.rows(`SELECT (SELECT count(*) FROM audience_import_plans WHERE fingerprint='${fingerprint}')+(SELECT count(*) FROM audience_import_plan_chunks WHERE fingerprint='${fingerprint}')+(SELECT count(*) FROM audience_import_plan_contacts WHERE fingerprint='${fingerprint}') n`))[0].n;
  const unwanted = (await choose('2027-01-15', 'eve')).fingerprint;
  expect(await kept(unwanted)).toBeGreaterThan(0);
  await page.getByRole('region', { name: 'Start reviewed import' }).screenshot({ path: test.info().outputPath('withdraw-import.png') });
  await page.getByRole('button', { name: 'Withdraw import', exact: true }).click();
  await expect(page.getByText('Import withdrawn. Nobody was imported, and this review is deleted.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Start reviewed import' })).toHaveCount(0);
  expect(await kept(unwanted)).toBe(0);
  const begin = (fingerprint: string) => site.call('/api/audience/imports', { method: 'POST', cookie, body: { fingerprint } }), withdraw = (fingerprint: string) => site.call(`/api/audience/import-preview/${fingerprint}/withdraw`, { method: 'POST', cookie });
  await json(await begin(unwanted), 409);
  await json(await withdraw(unwanted), 409);
  expect(await site.rows(`SELECT actor_type FROM lifecycle_audit_entries WHERE action='import.withdrawn' AND entity_id='${unwanted}'`)).toEqual([{ actor_type: 'operator' }]);

  // Only the same list of the same tool in this Mango.
  const offered = async (name = exported('2027-02-01'), preset = 'beehiiv', from = { site, cookie }) =>
    (await json(await from.site.call(previewPath, { method: 'POST', cookie: from.cookie, body: { files: [{ name, preset, csv: listed('dora') }] } }), 200)).attestationSources[0].last;
  const last = await newest();
  expect((await offered()).at).toBe(last.created_at);
  expect(await offered('paid-readers-2027-02-01.csv')).toBeUndefined();
  expect(await offered(undefined, 'omnisend')).toBeUndefined();
  expect(await offered(undefined, undefined, other)).toBeUndefined();
  // Taking the import back removes its people, not what the owner said. Withdrawing the answers does.
  const { jobs } = await json(await site.call('/api/audience/imports', { cookie }), 200);
  expect((await json(await site.call(`/api/audience/imports/${jobs[0].id}/undo`, { method: 'POST', cookie, body: {} }), 200)).job.state).toBe('undone');
  expect(await status('cara')).toBeUndefined();
  expect((await offered()).at).toBe(last.created_at);
  await json(await site.call(`/api/audience/attestations/${last.id}/revoke`, { method: 'POST', cookie }), 200);
  expect(await offered()).toBeUndefined();

  // Started and withdrawn at once, as one job and as a stream of pages: one of the two happens, whole.
  for (const size of [1, 400]) {
    const names = Array.from({ length: size }, (_, index) => `race-${size}-${index}`);
    const { fingerprint } = await json(await site.call(previewPath, { method: 'POST', cookie, body: { files: [{ name: `race-${size}.csv`, preset: 'beehiiv', csv: listed(...names) }] } }), 200);
    const [begun, taken] = await Promise.all([begin(fingerprint), withdraw(fingerprint)]);
    expect([begun.status, taken.status].sort()).toEqual([200, 409]);
    if (taken.status !== 200) continue;
    expect(await kept(fingerprint)).toBe(0);
    expect(await status(names[0])).toBeUndefined();
    expect((await site.rows('SELECT count(*) n FROM ik_d1_staging'))[0].n).toBe(0);
  }
}
