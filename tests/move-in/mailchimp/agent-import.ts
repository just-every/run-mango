import { gzipSync } from 'node:zlib';
import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations } from '../../newsletter-ui/browser-checks';
import { openPage } from '../../support/navigation';
import { attest, scope, type Store } from './store';

type File = { name: string; csv: string; preset: string; mapping?: Record<string, string> };
export const permission = 'data:import subscribers:read';
/** What an agent's own script sends: the export's files, compressed. */
export const sent = (files: File[]) => files.map(({ name, csv, preset, mapping }) => ({ name, source: preset, gzip: gzipSync(csv).toString('base64'), ...(mapping ? { columns: mapping } : {}) }));
const again = () => ({ idempotency_key: crypto.randomUUID() });

const outline = (value: any) => ({ state: value.state, counts: value.counts, unread: value.status_unread, notes: value.notes.items.map((item: any) => item.reason), open: value.owner_questions.open, waiting: value.owner_questions.people_waiting, rejected: value.rejected.total, next: value.next });
export const plan = (store: Store, files: File[]) => store.agent('mango.data.import_plan', { files: sent(files), ...again() }, permission, outline);
export const planAgain = (store: Store, planId: string) => store.agent('mango.data.import_plan', { plan_id: planId, ...again() }, permission, outline);
export const status = (store: Store, planId: string) => store.agent('mango.data.import_status', { plan_id: planId }, permission, value => ({ state: value.state, records: value.records, holds_now: value.holds_now }));

/** The owner's own act on the Import page: six answers and the typed name for each group the plan names. */
export async function answer(store: Store, planned: any, change: (item: any) => any = item => item, wording: Partial<typeof scope> = {}) {
  const { plans } = await store.site.api('/api/audience/import-plans'), waiting = plans.find((item: any) => item.id === planned.plan_id);
  const body = await store.site.api(`/api/audience/import-plans/${planned.plan_id}/answers`, 'PUT', { consent: { ...scope, ...wording }, attestations: waiting.groups.map((group: any) => change(attest(group.sourceKey, group.sourceName))) });
  store.note('owner', `answers ${waiting.groups.length} consent group(s) on the Import page`, true, body.plan.groups.map((group: any) => [group.sourceName, group.people]));
  return body.plan;
}

/** The owner's Import page. The hosted Worker has no public address, so the browser's requests are passed to it. */
export async function ownerImportPage(page: Page, store: Store, address = `${store.site.origin}/app/audience/import`) {
  const { site } = store;
  await page.route(url => url.origin === site.origin, async route => {
    const request = route.request(), path = request.url().slice(site.origin.length);
    if (request.method() !== 'GET') return route.fulfill({ json: await site.api(path, request.method(), request.postDataJSON()) });
    const response = await site.read(path);
    return route.fulfill({ status: response.status, headers: Object.fromEntries([...response.headers].filter(([name]: string[]) => name !== 'content-encoding')), body: Buffer.from(await response.arrayBuffer()) });
  });
  await openPage(page, address);
}
async function importPage(page: Page, store: Store, planned: any) {
  expect(planned.owner_questions.answer_at).toBe(`${store.site.origin}/app/audience/import?plan=${planned.plan_id}`);
  await ownerImportPage(page, store, planned.owner_questions.answer_at);
  return page.getByRole('region', { name: /^Import prepared by/ }).filter({ hasText: planned.files[0].name });
}
/** The page keeps itself up to date; it leaves before the Worker does. */
export async function leave(page: Page) {
  await page.goto('about:blank');
  await page.unrouteAll({ behavior: 'wait' });
}

/** The owner takes a prepared import back by hand, after looking at what that means. */
export async function withdrawOnPage(page: Page, store: Store, planned: any) {
  const prepared = await importPage(page, store, planned);
  await prepared.getByRole('button', { name: 'Withdraw import' }).click();
  await prepared.getByRole('button', { name: 'Keep import' }).click();
  await prepared.getByRole('button', { name: 'Withdraw import' }).click();
  await test.info().attach('owner-withdraws', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  await prepared.getByRole('button', { name: 'Confirm withdrawal' }).click();
  await expect(prepared.getByRole('status')).toHaveText('You withdrew this import before it started. Nobody was imported, and the files are deleted.');
  // Nothing on the page asks about it any more.
  await expect(prepared.getByRole('button')).toHaveCount(0);
  await expect(prepared.getByRole('radio')).toHaveCount(0);
  await expectNoSeriousAxeViolations(page, 'owner-withdraws');
  await leave(page);
}

/** The same act by hand, on the page the agent's answer names. */
export async function answerOnPage(page: Page, store: Store, planned: any) {
  const prepared = await importPage(page, store, planned);
  for (const [label, value] of [['Brand or legal sender', scope.brandOrLegalSender], ['Disclosed frequency', scope.frequencyDisclosure], ['Destination jurisdiction', scope.destinationJurisdiction]]) await prepared.getByLabel(label, { exact: true }).fill(value);
  await prepared.getByRole('combobox', { name: 'Message category', exact: true }).selectOption(scope.messageCategory);
  // The page asks the very statements the agent was given.
  for (const group of planned.owner_questions.groups) await prepared.getByLabel(`Type the source name to confirm: ${group.group}`, { exact: true }).fill(group.group);
  // One statement left open: the page says at once that these people stay off the list.
  for (const radio of await prepared.getByRole('radio', { name: 'I attest', exact: true }).all()) await radio.check();
  await prepared.getByRole('radio', { name: 'Not sure', exact: true }).first().check();
  await prepared.getByRole('button', { name: 'Save answers for your agent' }).click();
  await expect(prepared.getByRole('status')).toHaveText(/Your answers are saved\. As they stand, [\d,]+ (person comes|people come) in as not subscribed/);
  await prepared.getByRole('radio', { name: 'I attest', exact: true }).first().check();
  await test.info().attach('owner-answers', { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  await expectNoSeriousAxeViolations(page, 'owner-answers');
  await prepared.getByRole('button', { name: 'Save answers for your agent' }).click();
  await expect(prepared.getByRole('status')).toHaveText(/Your answers are saved(?!\. As they stand)/);
  const status = await prepared.getByRole('status').innerText();
  // Nothing on the page asks for a second save once every answer is there.
  if (!status.includes('creation time')) await expect(prepared).not.toContainText('Save your answers, then');
  store.note('owner', 'answers on the Import page, by hand', true, status);
  await leave(page);
  return status;
}

/** The next export of a list the owner answered for: the page offers last time's answers and fills in nothing by itself. */
export async function lastAnswersOnPage(page: Page, store: Store, planned: any, exportCreatedAt: string) {
  const prepared = await importPage(page, store, planned), brand = prepared.getByLabel('Brand or legal sender', { exact: true });
  await expect(prepared).toContainText('Your last answers');
  await expect(brand).toHaveValue('');
  await prepared.getByRole('button', { name: 'Use these answers' }).click();
  await expect(brand).toHaveValue(scope.brandOrLegalSender);
  for (const group of planned.owner_questions.groups) await prepared.getByLabel(`Type the source name to confirm: ${group.group}`, { exact: true }).fill(group.group);
  await prepared.getByLabel(/^Export creation time/).fill(exportCreatedAt);
  await prepared.getByRole('button', { name: 'Save answers for your agent' }).click();
  await expect(prepared.getByRole('status').first()).toHaveText(/^Your answers are saved\. Ask your agent to go on/);
  await expect(prepared).not.toContainText('Your last answers');
  await leave(page);
}

/** Repeats the call until the import, or its undo, is done. */
export async function apply(store: Store, planId: string, undo = false) {
  for (let calls = 1; ; calls++) {
    const { refused, value, answer: raw } = await store.agent('mango.data.import_apply', { plan_id: planId, ...(undo ? { undo } : {}), ...again() }, permission);
    if (refused || value.done) return { refused, value, calls, raw };
  }
}
