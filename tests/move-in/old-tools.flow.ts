import { expect } from '@playwright/test';
import { answer, apply, permission, plan, planAgain } from './mailchimp/agent-import';
import { csv } from './mailchimp/company';
import { open } from './mailchimp/store';

const old = '2023-03-01 09:00:00', exported = '2026-01-31T09:00:00Z', year = 366 * 86_400_000;
type Kind = 'reader' | 'left' | 'bounced' | 'complained' | 'unconfirmed';
const person = (tool: string, kind: Kind) => `${kind}.${tool}@example.test`;
const table = (name: string, preset: string, ...rows: unknown[][]) => ({ name: `${name}.csv`, preset, csv: csv(rows) });

/** One export of each tool as it writes them, and what Mango must hold of the five kinds of people in it. */
const tools = [
  { tool: 'mailchimp', files: (at: (kind: Kind) => string) => [
    table('subscribed', 'mailchimp-subscribed', ['Email Address', 'First Name', 'Last Name', 'OPTIN_TIME', 'TAGS'], [at('reader'), 'Ana', 'Walker', old, '"VIP"']),
    table('unsubscribed', 'mailchimp-unsubscribed', ['Email Address', 'UNSUB_TIME'], [at('left'), old]),
    table('nonsubscribed', 'mailchimp-non-subscribed', ['Email Address'], [at('unconfirmed')]),
    table('cleaned', 'mailchimp-cleaned', ['Email Address', 'CLEAN_TIME'], [at('bounced'), old], [at('complained'), old])] },
  { tool: 'kit', files: (at: (kind: Kind) => string) => [
    table('subscribers', 'kit', ['First name', 'Email address', 'Created date and time', 'Status', 'Tags', 'last_name'], ['Ana', at('reader'), old, 'Confirmed', 'VIP', 'Walker'],
      ['', at('left'), old, 'Unsubscribed', '', ''], ['', at('bounced'), old, 'Bounced', '', ''], ['', at('complained'), old, 'Complained', '', ''], ['', at('unconfirmed'), old, 'Unconfirmed', '', ''])] },
  // beehiiv's suppression list is a file of its own: somebody on it can still read active in the export.
  { tool: 'beehiiv', files: (at: (kind: Kind) => string) => [
    table('beehiiv', 'beehiiv', ['email', 'status', 'first_name', 'last_name', 'tags'], [at('reader'), 'active', 'Ana', 'Walker', 'VIP'], [at('left'), 'inactive', '', '', ''], [at('unconfirmed'), 'pending', '', '', ''],
      [at('bounced'), 'active', '', '', ''], [at('complained'), 'active', '', '', '']),
    table('suppressed', 'csv-cleaned', ['email', 'status'], [at('bounced'), 'active'], [at('complained'), 'active'])] },
  { tool: 'omnisend', files: (at: (kind: Kind) => string) => [
    table('omnisend', 'omnisend', ['email', 'emailStatus', 'first_name', 'last_name', 'tags'], [at('reader'), 'subscribed', 'Ana', 'Walker', 'VIP'], [at('left'), 'unsubscribed', '', '', ''],
      [at('bounced'), 'bounced', '', '', ''], [at('complained'), 'complained', '', '', ''], [at('unconfirmed'), 'nonSubscribed', '', '', ''])] },
  { tool: 'customerio', files: (at: (kind: Kind) => string) => [
    table('customerio', 'customerio', ['email', 'subscription_status', 'unsubscribed', 'suppressed', 'first_name', 'last_name', 'tags'], [at('reader'), 'subscribed', 'false', 'false', 'Ana', 'Walker', 'VIP'], [at('left'), '', 'true', '', '', '', ''],
      [at('bounced'), 'bounced', '', '', '', '', ''], [at('complained'), '', '', 'true', '', '', ''], [at('unconfirmed'), '', 'false', '', '', '', ''])] },
  { tool: 'activecampaign', files: (at: (kind: Kind) => string) => [
    table('activecampaign', 'activecampaign', ['Email', 'Status', 'First Name', 'Last Name', 'Tags'], [at('reader'), 'Active', 'Ana', 'Walker', 'VIP'], [at('left'), 'Unsubscribed', '', '', ''],
      [at('bounced'), 'Bounced', '', '', ''], [at('complained'), 'Complained', '', '', ''], [at('unconfirmed'), '0', '', '', ''])] },
  // Brevo's blocklist holds everybody who left, bounced or complained. Who never confirmed is in neither filter.
  { tool: 'brevo', files: (at: (kind: Kind) => string) => [
    table('subscribed', 'brevo-subscribed', ['EMAIL', 'FIRSTNAME', 'LASTNAME'], [at('reader'), 'Ana', 'Walker']),
    table('blocklisted', 'brevo-blocklisted', ['EMAIL'], [at('left')], [at('bounced')], [at('complained')])] },
];

/** A list from each tool Mango knows: whoever left, bounced, complained or never confirmed stays off, the first letter reaches the readers, and a year of silence still counts. */
export async function oldTools() {
  const store = await open(), next = async (address: string) => (await store.agent('mango.subscribers.status', { email: address }, 'subscribers:read')).value;
  try {
    expect((await store.owner('/api/settings/properties', { key: 'first_name', label: 'First name', type: 'text' })).status).toBe(201);
    for (const { tool, files } of tools) {
      const sent = files(kind => person(tool, kind)), first = (await plan(store, sent)).value;
      expect(first.rejected, tool).toEqual({ total: 0, items: [] });
      // Only the reader rests on the owner's word, whatever the tool.
      expect(first, tool).toMatchObject({ counts: { rejected: 0, subscribed: 0 }, owner_questions: { open: 1, people_waiting: 1 } });
      expect(first.owner_questions.groups.map((group: any) => group.people), tool).toEqual([1]);
      if (tool === 'kit') {
        // Local time typed where UTC belongs is still to come: the answer stays open and says why.
        await answer(store, first, item => ({ ...item, exportCreatedAt: new Date(Date.now() + 13 * 3_600_000).toISOString() }));
        expect((await planAgain(store, first.plan_id)).value).toMatchObject({ counts: { subscribed: 0 }, owner_questions: { open: 1, people_waiting: 1, groups: [{ because: expect.stringContaining('later than now') }] } });
      }
      await answer(store, first, item => ({ ...item, exportCreatedAt: exported }));
      expect((await planAgain(store, first.plan_id)).value, tool).toMatchObject({ counts: { subscribed: 1 }, owner_questions: { open: 0, people_waiting: 0 } });
      expect((await apply(store, first.plan_id)).value.state, tool).toBe('applied');
      const held = Object.fromEntries((await store.rows(`SELECT email,email_status FROM contacts WHERE email LIKE '%.${tool}@example.test'`)).map(row => [row.email.split('.')[0], row.email_status]));
      const cleaned = 'suppressed';
      expect(held, tool).toEqual({ reader: 'subscribed', left: tool === 'brevo' ? cleaned : 'unsubscribed', bounced: cleaned, complained: cleaned, ...(tool === 'brevo' ? {} : { unconfirmed: tool === 'kit' ? 'pending' : 'non-subscribed' }) });
      for (const kind of ['left', 'bounced', 'complained'] as const) expect((await next(person(tool, kind))).next_issue.would_be_sent, `${tool} ${kind}`).toBe(false);
      expect(await next(person(tool, 'reader')), tool).toMatchObject({ subscription: { state: 'subscribed' }, next_issue: { would_be_sent: true } });
    }
    // One rule for names: the saved name is the whole one.
    expect(await store.rows("SELECT DISTINCT display_name FROM contacts WHERE email LIKE 'reader.%'")).toEqual([{ display_name: 'Ana Walker' }]);
    // The same files again, with an export time that is wrong: nobody who gets mail now is taken off.
    const again = tools.find(({ tool }) => tool === 'beehiiv')!, fresh = again.files(kind => person('beehiiv', kind));
    fresh[0].csv += `new.beehiiv@example.test,active,,,\n`;
    const later = (await plan(store, fresh)).value;
    await answer(store, later, item => ({ ...item, exportCreatedAt: new Date(Date.now() + 13 * 3_600_000).toISOString() }));
    const wrong = (await planAgain(store, later.plan_id)).value;
    expect(wrong).toMatchObject({ owner_questions: { open: 1, people_waiting: 1 } });
    expect(wrong.stops_mail).toBeUndefined();
    expect((await apply(store, later.plan_id)).value.state).toBe('applied');
    expect((await next(person('beehiiv', 'reader'))).subscription.state).toBe('subscribed');
    // A plain CSV has no old tool behind it: without the wording nobody is subscribed, and the plan says so.
    const plain = (await plan(store, [table('plain', 'csv-subscribed', ['email', 'optin_time', 'confirm_time'], ['plain@example.test', old, old])])).value;
    await answer(store, plain);
    expect((await planAgain(store, plain.plan_id)).value).toMatchObject({ counts: { subscribed: 0 }, owner_questions: { open: 1, people_waiting: 1, groups: [{ confirmed: false, because: expect.stringContaining('consent text') }] } });
    // Somebody in a doubtful file as well stays off, and the file that calls them subscribed counts them too.
    const both = (await plan(store, ['confirmed', 'doubtful'].map(name => table(name, 'kit', ['Email address', 'Status'], ['both.kit@example.test', 'Confirmed'], ...(name === 'confirmed' ? [['only.kit@example.test', 'Confirmed']] : []))))).value;
    await answer(store, both, item => item.typedSource.includes('doubtful') ? { ...item, answers: { ...item.answers, notPurchased: 'not-sure' } } : { ...item, exportCreatedAt: exported });
    const counted = (await planAgain(store, both.plan_id)).value, { plans } = await store.site.api('/api/audience/import-plans');
    expect(counted.counts.subscribed).toBe(1);
    expect(Object.fromEntries(plans.find((item: any) => item.id === both.plan_id).groups.map((group: any) => [group.sourceName, [group.people, group.waiting]]))).toEqual({ 'Kit — confirmed.csv': [2, 1], 'Kit — doubtful.csv': [1, 1] });
    // A corrected answer takes the warning away again.
    const moved = (await plan(store, [table('moved', 'kit', ['Email address', 'Status', 'Country'], [person('kit', 'reader'), 'Confirmed', 'Canada'])])).value;
    const stops = async () => [(await planAgain(store, moved.plan_id)).value.stops_mail?.people ?? 0, (await store.site.api('/api/audience/import-plans')).plans.find((item: any) => item.id === moved.plan_id).stopsMail];
    await answer(store, moved, item => ({ ...item, exportCreatedAt: exported }));
    expect(await stops()).toEqual([1, 1]);
    await answer(store, moved, item => ({ ...item, exportCreatedAt: exported }), { destinationJurisdiction: 'AU, NZ, US, JP, GB, CA' });
    expect(await stops()).toEqual([0, 0]);
    // Every tool's readers start their year at the import. A year later, silence counts.
    await store.rows(`UPDATE lifecycle_audit_entries SET occurred_at=occurred_at-${year} WHERE action='import.completed' RETURNING id`);
    for (const { tool } of tools) expect((await next(person(tool, 'reader'))).next_issue, tool).toMatchObject({ would_be_sent: false });
  } finally { await store.close(); }
}
