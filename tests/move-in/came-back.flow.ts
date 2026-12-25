import { expect, test, type Page } from '@playwright/test';
import { expectNoSeriousAxeViolations } from '../newsletter-ui/browser-checks';
import { answer, apply, leave, ownerImportPage, permission, plan, planAgain, status } from './mailchimp/agent-import';
import { csv } from './mailchimp/company';
import { importCsv, open } from './mailchimp/store';

const at = (name: string) => `${name}.back@example.test`, key = () => ({ idempotency_key: crypto.randomUUID() });
type Status = 'Confirmed' | 'Unsubscribed' | 'Bounced' | 'Complained';
const kit = (month: string, people: Record<string, Status>) => ({ name: `subscribers-2026-${month}-01.csv`, preset: 'kit',
  csv: csv([['Email address', 'Created date and time', 'Status', 'Tags'], ...Object.entries(people).map(([name, said]) => [at(name), '2023-03-01 09:00:00', said, ''])]) });
const mailchimp = (code: string, rows: string[][]) => ({ name: `subscribed_email_audience_export_${code}.csv`, preset: 'mailchimp-subscribed', csv: csv([['Email Address', 'OPTIN_TIME', 'CONFIRM_TIME'], ...rows]) });

/** People who left Mango and are subscribed in the old tool: who signed up again there, who was only never taken off, and who must not be asked. */
export async function cameBack(page: Page) {
  const store = await open({ challenge: true }), { site } = store;
  const counts = (value: any) => Object.fromEntries(['signed_up_again', 'still_listed', 'leave_alone'].map(group => [group, value.left_but_subscribed_there?.[group]?.people ?? 0]));
  const named = async () => Object.fromEntries((await site.api('/api/audience/import-left')).people.map((person: any) => [person.email.split('.')[0], person.group]));
  const stops = () => store.rows("SELECT email,email_status FROM contacts WHERE email_status<>'subscribed' ORDER BY email");
  const importKit = async (file: ReturnType<typeof kit>, made = () => new Date().toISOString()) => {
    let planned = (await plan(store, [file])).value;
    if (planned.owner_questions.open) {
      await answer(store, planned, item => ({ ...item, exportCreatedAt: made() }));
      planned = (await planAgain(store, planned.plan_id)).value;
    }
    const applied = (await apply(store, planned.plan_id)).value;
    expect(applied.state).toBe('applied');
    // The agent reads the same numbers before, at the end of and after the import, and no address.
    const after = (await status(store, planned.plan_id)).value;
    expect([counts(applied), counts(after)]).toEqual([counts(planned), counts(planned)]);
    for (const value of [planned, applied, after]) expect(JSON.stringify(value)).not.toContain('@example.test');
    return planned;
  };
  try {
    const first = { bea: 'Unsubscribed', ana: 'Confirmed', cy: 'Confirmed', dee: 'Confirmed', gus: 'Confirmed', hal: 'Confirmed', eve: 'Bounced', fay: 'Complained', ray: 'Confirmed' } as const;
    expect((await importKit(kit('10', first))).left_but_subscribed_there).toBeUndefined();
    const idOf = async (name: string) => (await store.rows(`SELECT id FROM contacts WHERE email='${at(name)}'`))[0].id;
    // Gus was changed in Mango before he left, so later imports leave his record alone.
    await store.rows(`UPDATE contacts SET display_name='Gus',updated_at=updated_at+1 WHERE id='${await idOf('gus')}' RETURNING id`);
    for (const name of ['ana', 'dee', 'gus', 'hal']) expect((await store.agent('mango.subscribers.unsubscribe', { email: at(name), reason: 'email', ...key() }, 'preferences:write')).refused).toBe(false);
    expect((await store.agent('mango.subscribers.stop_all', { email: at('cy'), how: 'email', words: 'Never write to me again.', ...key() }, 'subscribers:write')).refused).toBe(false);
    let { receipt } = await site.api(`/api/contacts/${await idOf('hal')}`, 'DELETE');
    while (receipt.state === 'pending') ({ receipt } = await site.api(`/api/audience/erasures/${receipt.reference}/resume`, 'POST', {}));

    // Bea left in Kit and is confirmed there now: she signed up again. Ana left only in Mango, so Kit never knew.
    const everybody = Object.fromEntries(Object.keys(first).map(name => [name, 'Confirmed'])) as Record<keyof typeof first, Status>;
    const lastWord = async () => (await store.agent('mango.subscribers.status', { email: at('dee') }, 'subscribers:read')).value.said_stop;
    const said = await lastWord();
    expect(said).toMatchObject({ said_to: 'Mango, recorded by the company after the person asked' });
    // This one may answer with an address, so it does not go through the check that no answer holds one.
    const heard = async () => (await site.otherAgent('mango.stops.read', {}, 'stops:read')).result.structuredContent;
    const passedOn = (await heard()).stops;
    const second = await importKit(kit('11', { ...everybody, dee: 'Unsubscribed', gus: 'Unsubscribed' }));
    expect(counts(second)).toEqual({ signed_up_again: 1, still_listed: 1, leave_alone: 4 });
    expect(second.left_but_subscribed_there.owner_page).toBe(`${site.origin}/app/audience/import`);
    expect(await named()).toEqual({ bea: 'signed_up_again', ana: 'still_listed', cy: 'leave_alone', eve: 'leave_alone', fay: 'leave_alone', hal: 'leave_alone' });
    // Kit only repeats that Dee left. When and where she said it stays what Mango recorded.
    expect(await lastWord()).toEqual(said);
    // The company's other tools still hear of everybody who left, and of Dee with the time in Kit's list: she may have said yes there in between.
    const now = (await heard()).stops, of = (list: typeof now, name: string) => list.find((stop: { email: string }) => stop.email === at(name));
    expect(now.map((stop: { email: string }) => stop.email)).toEqual(expect.arrayContaining(passedOn.map((stop: { email: string }) => stop.email)));
    expect(Date.parse(of(now, 'dee').at)).toBeGreaterThan(Date.parse(of(passedOn, 'dee').at));
    // Dee and Gus were unsubscribed in Kit after they left Mango, and then came back there.
    const before = await stops();
    expect(counts(await importKit(kit('12', everybody)))).toEqual({ signed_up_again: 3, still_listed: 1, leave_alone: 4 });
    expect(await named()).toMatchObject({ bea: 'signed_up_again', dee: 'signed_up_again', gus: 'signed_up_again', ana: 'still_listed' });
    // A file made before they left says nothing about them now, and changes nothing.
    expect((await importKit(kit('09', { bea: 'Confirmed', ana: 'Confirmed', ray: 'Confirmed', new: 'Confirmed' }), () => '2026-09-01T09:00:00Z')).left_but_subscribed_there).toBeUndefined();
    expect(Object.keys(await named())).toHaveLength(8);
    expect(await stops()).toEqual(before);

    // Mailchimp writes the sign-up time. The owner imports these files by hand and sees who it is before starting.
    const old = '2024-03-01 09:00:00';
    await importCsv(store, [mailchimp('a1b2c3', [[at('mia'), old, old], [at('ned'), old, old]])]);
    for (const name of ['mia', 'ned']) await store.agent('mango.subscribers.unsubscribe', { email: at(name), reason: 'email', ...key() }, 'preferences:write');
    await new Promise(done => setTimeout(done, 1100));
    const { preview } = await importCsv(store, [mailchimp('d4e5f6', [[at('mia'), old, new Date().toISOString().slice(0, 19).replace('T', ' ')], [at('ned'), old, old]])]);
    expect(preview.body.rows.map((row: any) => [row.email.split('.')[0], row.listed?.group])).toEqual([['mia', 'signed_up_again'], ['ned', 'still_listed']]);
    expect(await named()).toMatchObject({ mia: 'signed_up_again', ned: 'still_listed' });

    await ownerImportPage(page, store);
    const panel = page.getByRole('region', { name: 'People who left and are subscribed in the old tool' }), again = panel.getByRole('region', { name: 'Signed up again in the old tool' });
    await expect(again.getByRole('listitem')).toHaveCount(4);
    await expect(again.getByRole('link', { name: at('bea') })).toBeVisible();
    await expect(again.getByRole('listitem').filter({ hasText: at('bea') })).toContainText(/Unsubscribed in subscribers-2026-10-01\.csv, read .+\. Subscribed in subscribers-2026-11-01\.csv/);
    await expect(again).toContainText(`${site.origin}/subscribe`);
    await expect(panel.getByRole('region', { name: 'Do not ask these people' })).toContainText(at('cy'));
    for (const [name, width] of [['desktop', 1440], ['phone', 390]] as const) {
      await page.setViewportSize({ width, height: 1000 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
      await panel.screenshot({ path: test.info().outputPath(`came-back-${name}.png`) });
    }
    await expectNoSeriousAxeViolations(page, 'came-back');
    await page.setViewportSize({ width: 1440, height: 1000 });
    // A preview names them before anything is imported.
    const next = kit('12', { bea: 'Confirmed', ray: 'Confirmed' });
    await page.getByLabel('Choose CSV files', { exact: true }).setInputFiles({ name: next.name, mimeType: 'text/csv', buffer: Buffer.from(next.csv) });
    await page.getByRole('combobox', { name: `Preset for ${next.name}`, exact: true }).selectOption(next.preset);
    await page.getByRole('button', { name: 'Preview import', exact: true }).click();
    const previewed = page.getByRole('region', { name: 'In these files: people who left and are subscribed there' });
    await expect(previewed.getByRole('listitem')).toHaveText([new RegExp(at('bea'))]);
    await previewed.screenshot({ path: test.info().outputPath('came-back-preview.png') });
    await leave(page);

    // Once Ana is unsubscribed in Kit too, there is nothing left to say about her.
    await importKit(kit('12', { ana: 'Unsubscribed' }));
    expect(await named()).not.toHaveProperty('ana');
    // Nobody was put back, and nobody was mailed.
    const readers = () => store.rows("SELECT email FROM contacts WHERE email_status='subscribed' ORDER BY email");
    expect(await readers()).toEqual([{ email: at('new') }, { email: at('ray') }]);
    expect(store.edge.sends).toEqual([]);
    // Bea joins on the page the owner sent her and presses the link in her mail. Only then is she a reader again, and off this list.
    const { disclosure } = await site.api('/subscribe/info'), { receipt: formReceipt } = await site.api('/subscribe/info', 'POST', { embedded: false, medium: 'direct' });
    await site.api('/subscribe', 'POST', { email: at('bea'), consent: true, disclosure, formReceipt, 'cf-turnstile-response': crypto.randomUUID() });
    expect(await named()).toHaveProperty('bea');
    const link = store.edge.sends.at(-1)!.body.content.find((part: any) => part.type === 'text/plain').value.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0];
    expect((await site.request(link, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })).status).toBe(200);
    expect(await named()).not.toHaveProperty('bea');
    expect(counts(await importKit(kit('12', { bea: 'Confirmed', ray: 'Confirmed' })))).toEqual({ signed_up_again: 0, still_listed: 0, leave_alone: 0 });
    expect(await readers()).toEqual([{ email: at('bea') }, { email: at('new') }, { email: at('ray') }]);
  } finally { await store.close(); }
}
