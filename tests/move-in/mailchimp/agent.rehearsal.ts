import { expect, test } from '@playwright/test';
import { answer, apply, permission, plan, planAgain, sent, status } from './agent-import';
import { exports } from './company';
import { open, presetOf, type Store } from './store';

// SCALE=1 is the whole company of 9,012; the default is a tenth of it.
const scale = Number(process.env.SCALE ?? 0.1);
const files = (audience: Record<string, string>, raffle: string) => [...Object.entries(audience).map(([name, csv]) => ({ name, csv, preset: presetOf(name) })),
  { name: 'tag_xmas_raffle_2021.csv', csv: raffle, preset: 'mailchimp-non-subscribed' }];
const statuses = async (store: Store) => Object.fromEntries((await store.rows('SELECT email_status status,count(*) n FROM contacts GROUP BY 1')).map(row => [row.status, row.n]));
/** Everything Mango keeps of what the agent sent, beside the contacts themselves. */
const held = async (store: Store) => (await store.rows(`SELECT (SELECT count(*) FROM agent_import_plan_chunks) files,(SELECT count(*) FROM agent_import_plan_contacts) people,
  (SELECT count(*) FROM agent_import_plans WHERE plan_json LIKE '%@%') plans,(SELECT count(*) FROM agent_door_audit WHERE instr(row||coalesce(evidence,''),'@example.')>0) calls`))[0];

test('an agent moves the audience alone but for the owner\'s answers, and takes it back', async () => {
  const company = exports(scale), store = await open();
  try {
    const all = (kind: string) => company.everyone.filter(person => person.kind === kind).length, doubtful = company.everyone.filter(person => person.raffle).length;
    const expected = { subscribed: all('subscribed') - doubtful, 'non-subscribed': all('nonsubscribed') + doubtful, unsubscribed: all('unsubscribed'), suppressed: all('cleaned') };
    // No permission an agent already holds opens the import.
    for (const scope of ['segments:write', 'campaigns:write', 'campaigns:send', 'flows:write']) expect((await store.site.tools(scope)).map((tool: any) => tool.name).filter((name: string) => name.startsWith('mango.data.'))).toEqual([]);

    const first = await plan(store, files(company.audience, company.raffle));
    expect(first.value).toMatchObject({ state: 'planned', counts: { created: company.everyone.length, rejected: 0, subscribed: 0 }, owner_questions: { open: 1, people_waiting: expected.subscribed } });
    expect(await store.rows('SELECT count(*) n FROM contacts')).toEqual([{ n: 0 }]);
    // Only the owner answers, and only then does the same plan count them as subscribed.
    await answer(store, first.value);
    const ready = await planAgain(store, first.value.plan_id);
    expect(ready.value).toMatchObject({ plan_id: first.value.plan_id, counts: { created: company.everyone.length, subscribed: expected.subscribed }, owner_questions: { open: 0 } });

    // The Worker goes away twice: while the import is being prepared, and while people are being written.
    const step = () => store.agent('mango.data.import_apply', { plan_id: first.value.plan_id, idempotency_key: crypto.randomUUID() }, permission);
    for (const cut of [scale * 9_000, 3_000]) {
      const call = step().catch(() => undefined);
      await new Promise(done => setTimeout(done, cut));
      await store.site.reopen(); await call;
      store.note('agent', 'cut off', true, (await status(store, first.value.plan_id)).value.records);
      await step();
    }
    const moved = await apply(store, first.value.plan_id);
    expect(moved.value).toMatchObject({ state: 'applied', done: true });
    expect(await statuses(store)).toEqual(expected);
    expect(await held(store)).toEqual({ files: 0, people: 0, plans: 0, calls: 0 });
    const { holds_now } = (await status(store, first.value.plan_id)).value, tagged = (tag: string) => company.everyone.filter(person => person.tags.includes(tag));
    expect(holds_now).toMatchObject({ people: company.everyone.length, subscribed: expected.subscribed, unsubscribed: expected.unsubscribed, suppressed: expected.suppressed });
    for (const tag of ['VIP', 'Gift buyer, Christmas']) expect(holds_now.tags.items).toContainEqual({ tag, people: tagged(tag).length });
    // Afterwards the agent keeps the tags right, for the people of a list it was given.
    const count = (tag: string) => store.agent('mango.segments.preview', { definition: { name: tag, exclusions: [], inclusion: { version: 1, operator: 'all', predicates: [{ sourceType: 'contact', field: 'tags', comparator: 'contains', value: tag }] } } }, 'segments:read',
      value => ({ member_count: value.member_count, eligible_count: value.eligible_count }));
    expect((await count('VIP')).value).toMatchObject({ member_count: tagged('VIP').length, eligible_count: tagged('VIP').filter(person => person.kind === 'subscribed' && !person.raffle).length });
    const guests = company.everyone.slice(0, 5000 * scale).map(person => person.email);
    const change = (args: object) => store.agent('mango.contacts.tag', { emails: guests, ...args, idempotency_key: crypto.randomUUID() }, 'contacts:tag subscribers:read', value => ({ people: value.people, tags: value.tags }));
    for (const changed of [guests.length, 0]) expect((await change({ add: ['market-day'] })).value).toMatchObject({ people: guests.length, tags: [{ changed }] });
    expect((await count('market-day')).value.member_count).toBe(guests.length);
    expect(await statuses(store)).toEqual(expected);
    // The same files again are the same import, and it writes nobody.
    expect((await plan(store, files(company.audience, company.raffle))).value).toMatchObject({ plan_id: first.value.plan_id, already_applied: true });
    expect((await apply(store, first.value.plan_id)).value.state).toBe('applied');

    // Five days later: 14 joined on the old form, 9 left and 2 bounced.
    const later = await plan(store, files(company.delta, company.raffle));
    expect(later.value.counts).toMatchObject({ created: 14, updated: company.left.length + company.bounced.length, rejected: 0 });
    // The question is about the 14 only, and leaving it open takes nobody off the list.
    expect(later.value).toMatchObject({ counts: { subscribed: 0, not_subscribed: 14 }, owner_questions: { open: 1, people_waiting: 14 } });
    await answer(store, later.value);
    await planAgain(store, later.value.plan_id);
    expect((await apply(store, later.value.plan_id)).value.state).toBe('applied');
    expect(await statuses(store)).toEqual({ ...expected, subscribed: expected.subscribed + 14 - company.left.length - company.bounced.length,
      unsubscribed: expected.unsubscribed + company.left.length, suppressed: expected.suppressed + company.bounced.length });

    for (const id of [later.value.plan_id, first.value.plan_id]) expect((await apply(store, id, true)).value).toMatchObject({ state: 'undone', done: true });
    expect(await store.rows('SELECT count(*) n FROM contacts')).toEqual([{ n: 0 }]);
    expect((await store.rows('SELECT count(DISTINCT destination_hash) n FROM surviving_opt_outs'))[0].n).toBe(expected.unsubscribed + expected.suppressed + company.left.length + company.bounced.length);
    // Nobody was mailed, and nobody waits in a welcome or a flow.
    expect(store.edge.sends.filter((send: any) => send.body.headers?.['List-Unsubscribe'])).toEqual([]);
    expect(await held(store)).toEqual({ files: 0, people: 0, plans: 0, calls: 0 });
  } finally { await store.close(); }
});
