import { expect, type Page } from '@playwright/test';
import { mailchimpEdge, mailchimpMember } from '../go-live/mailchimp-edge';
import { answer, answerOnPage, apply, lastAnswersOnPage, permission, plan, planAgain, sent, status, withdrawOnPage } from './mailchimp/agent-import';
import { csv } from './mailchimp/company';
import { open, type Store } from './mailchimp/store';

const reader = (n: number) => `reader.${n}@example.test`;
const subscribed = (numbers: number[]) => ({ name: 'subscribed.csv', preset: 'mailchimp-subscribed', csv: csv([['Email Address', 'First Name', 'OPTIN_TIME', 'CONFIRM_TIME', 'TAGS'], ...numbers.map(n => [reader(n), `Reader ${n}`, '2024-03-01 00:00:00', '2024-03-01 00:05:00', n % 4 ? '' : '"VIP"'])]) });
const unsubscribed = (numbers: number[]) => ({ name: 'unsubscribed.csv', preset: 'mailchimp-unsubscribed', csv: csv([['Email Address', 'First Name', 'UNSUB_TIME'], ...numbers.map(n => [reader(n), `Reader ${n}`, '2025-03-01 00:00:00'])]) });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, index) => from + index);
const statusOf = async (store: Store, n: number) => (await store.rows(`SELECT email_status s FROM contacts WHERE email='${reader(n)}'`))[0]?.s;
const people = async (store: Store) => (await store.rows('SELECT count(*) n FROM contacts'))[0].n;
const code = (answered: any) => JSON.parse(answered.answer.result.content[0].text).code;
const key = () => ({ idempotency_key: crypto.randomUUID() });
const start = async (store: Store, planId: string, more: object = {}) => {
  const request = key();
  const response = await store.agent('mango.data.import_apply', { plan_id: planId, ...more, ...request }, permission);
  return { ...response, ...request };
};

/** Each page belongs to this plan's one stream. A retry must never write a reader twice. */
async function expectWrites(store: Store, planId: string, done: number) {
  expect(await store.rows(`SELECT count(DISTINCT s.id) streams, count(p.target_id) writes, count(DISTINCT p.target_id) readers
    FROM ik_d1_streams s LEFT JOIN ik_d1_stream_pages g ON g.stream_id=s.id
    LEFT JOIN ik_provenance p ON p.job_id=g.job_id AND p.target_kind='contact' AND p.reversed=0
    WHERE s.operation_key='${planId}'`)).toEqual([{ streams: 1, writes: done, readers: done }]);
}

const audience = (store: Store) => store.rows(`SELECT c.email, c.email_status AS contact, a.email AS address, a.channel_status AS channel,
    (SELECT count(*) FROM audience_import_observations o WHERE o.contact_id=c.id) AS observations
  FROM contacts c LEFT JOIN contact_email_addresses a ON a.contact_id=c.id ORDER BY c.email`);

/** Check every address, including opt-outs and the observations retained through an earlier undo. */
async function expectReaders(store: Store, planId: string, stops: number[], before: Awaited<ReturnType<typeof audience>> = []) {
  const optedOut = new Set([0, ...range(500, 520), ...stops].map(reader));
  const prior = new Map<string, number>(before.map(row => [row.email, row.observations]));
  const expected = range(0, 520).map(reader).sort().map(email => {
    const state = optedOut.has(email) ? 'unsubscribed' : 'subscribed';
    return { email, contact: state, address: email, channel: state, observations: (prior.get(email) ?? 0) + 1 };
  });
  expect(await audience(store)).toEqual(expected);
  await expectWrites(store, planId, 520);
}

/** Match each reply to the decision, usage and saved progress for its own idempotency key. */
async function checkStart(store: Store, planId: string, call: Awaited<ReturnType<typeof start>>) {
  const { refused, value, answer: { result }, idempotency_key } = call;
  expect(result.resultType).toBe('complete');
  expect(result.isError).toBe(refused);
  const decision = result._meta['com.runeditrun/decision'];
  const error = result._meta['com.runeditrun/error'];
  const db = await store.site.database('DB');
  const { results } = await db.prepare(`SELECT json_extract(a.row,'$.outcome') outcome, json_extract(a.row,'$.code') code,
      json_extract(a.row,'$.decision') decision, a.evidence IS NOT NULL policy, u.decision_id IS NOT NULL charged,
      c.state claim, json_extract(c.outcome,'$.result.records.done') checkpoint
    FROM agent_door_audit a LEFT JOIN agent_door_usage u ON u.decision_id=a.id
    LEFT JOIN agent_door_calls c ON c.agent=a.agent AND c.key=json_extract(a.row,'$.idempotency_key')
    WHERE json_extract(a.row,'$.tool')='mango.data.import_apply' AND json_extract(a.row,'$.idempotency_key')=?`).bind(idempotency_key).all();
  if (refused) {
    expect(value).toBeUndefined();
    // The door can time out before deciding. Only an admitted call can lose Mango's race to start the plan.
    const busy = decision === null;
    const expectedCode = busy ? 'decision_busy' : 'import_refused';
    for (const reply of [error, JSON.parse(result.content[0].text)]) {
      expect(reply.code).toBe(expectedCode);
      expect(reply.cause).toBe(busy ? undefined : 'another_call');
    }
    if (!busy) expect(decision.disposition).toBe('autonomous');
    expect(results).toEqual([{ outcome: 'refused', code: expectedCode, decision: busy ? 'none' : 'autonomous',
      policy: busy ? 0 : 1, charged: 0, claim: null, checkpoint: null }]);
  } else {
    expect(error).toBeUndefined();
    expect(decision.disposition).toBe('autonomous');
    const checkpoint = value.records.done, complete = checkpoint === 520;
    expect(Number.isInteger(checkpoint)).toBe(true);
    expect(checkpoint).toBeGreaterThanOrEqual(0);
    expect(checkpoint).toBeLessThanOrEqual(520);
    expect(value).toMatchObject({ plan_id: planId, records: { total: 520 }, state: complete ? 'applied' : 'applying', done: complete });
    expect(results).toEqual([{ outcome: 'done', code: null, decision: 'autonomous',
      policy: 1, charged: 1, claim: 'done', checkpoint }]);
  }
}

/** An agent imports an audience within the owner's answers, policy and Pause, through a cut-off, an opt-out and an undo. */
export async function agentImport(page: Page) {
  const mailchimp = mailchimpEdge({ members: range(0, 520).map(n => mailchimpMember(reader(n), n < 500 ? 'subscribed' : 'unsubscribed')) }), store = await open({ mailchimp }), { site } = store;
  const compare = () => store.owner('/api/settings/incumbent-restrictions', { dataCenter: mailchimp.dataCenter, audienceId: mailchimp.audienceId, apiKey: 'synthetic-mango-2499', consent: true }, body => body);
  try {
    // 0 is in both files: the opt-out wins. 1 is listed twice and counts once, also in the owner's question.
    const files = [subscribed([...range(0, 500), 1]), unsubscribed([0, ...range(500, 520)])];
    // What an agent gets wrong is said plainly, and names nobody.
    for (const wrong of [{ files: [{ name: 'a.csv', source: 'mailchimp-subscribed', gzip: 'bm90IGd6aXA=' }] }, { files: sent(files).map(file => ({ ...file, name: 'same.csv' })) }, { plan_id: 'a'.repeat(64) },
      { files: [{ name: 'a.csv', source: 'mailchimp-subscribed', text: `Email Address,Password\n${reader(1)},hunter2\n` }] }]) {
      const refused = await store.agent('mango.data.import_plan', { ...wrong, ...key() }, permission);
      expect(refused.refused).toBe(true);
    }

    const first = (await plan(store, files)).value;
    expect(first).toMatchObject({ counts: { created: 520, subscribed: 0, unsubscribed: 21, rejected: 0 }, owner_questions: { open: 1, people_waiting: 499 } });
    // "Not sure" is no yes, and neither is a yes to five of six.
    await answer(store, first, item => ({ ...item, answers: { ...item.answers, wording: 'not-sure' } }));
    expect((await planAgain(store, first.plan_id)).value).toMatchObject({ counts: { subscribed: 0 }, owner_questions: { open: 1 } });
    // A no says so, and subscribes nobody either.
    await answer(store, first, item => ({ ...item, answers: { ...item.answers, brand: 'no' } }));
    const refusal = (await planAgain(store, first.plan_id)).value;
    expect(refusal).toMatchObject({ counts: { subscribed: 0 }, owner_questions: { open: 1, groups: [{ because: 'the owner answered no' }] } });
    expect(refusal.owner_questions.groups[0].statements[0].answer).toBe('no');
    // An answer given after the counts stops the apply until they are read again.
    await answerOnPage(page, store, first);
    const early = await start(store, first.plan_id);
    expect([early.refused, code(early)]).toEqual([true, 'import_refused']);
    expect((await planAgain(store, first.plan_id)).value).toMatchObject({ counts: { subscribed: 499, unsubscribed: 21 }, owner_questions: { open: 0 } });

    // The owner's policy decides the whole import once, with its size, and Pause stops it.
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }, { id: 'people', class: 'sensitive', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }]);
    const held = await site.call('mango.data.import_apply', { plan_id: first.plan_id, ...key() }, permission);
    expect(held.result.resultType).toBe('input_required');
    expect(await people(store)).toBe(0);
    expect((await site.decide(held)).body.approval.state).toBe('executed');
    const started = (await status(store, first.plan_id)).value;
    expect(started).toMatchObject({ state: 'applying', records: { done: await people(store), total: 520 } });
    expect(await people(store)).toBeGreaterThan(0);
    expect(await people(store)).toBeLessThan(520);
    await site.control('/agents/api/pause', { paused: true });
    expect(code(await start(store, first.plan_id))).toBe('agents_paused');
    await site.control('/agents/api/pause', { paused: false });
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' }]);

    // Two people press unsubscribe in an old letter: one is in Mango already, one still waits in the import.
    // Leave 7 for the later export and 9 as its subscribed control.
    const candidates = range(1, 500).filter(n => n !== 7 && n !== 9);
    const written = new Set((await store.rows("SELECT email FROM contacts WHERE email_status='subscribed'")).map(row => row.email));
    const inside = candidates.find(n => written.has(reader(n)))!, outside = candidates.find(n => !written.has(reader(n)))!;
    expect(await statusOf(store, outside)).toBeUndefined();
    for (const n of [inside, outside]) Object.assign(mailchimp.members[n], { status: 'unsubscribed', last_changed: new Date().toISOString() });
    expect((await compare()).status).toBe(201);
    expect(await statusOf(store, inside)).toBe('unsubscribed');

    // The next call is cut off: the Worker goes away under it. The one after goes on, and nobody is written twice.
    const cut = store.agent('mango.data.import_apply', { plan_id: first.plan_id, ...key() }, permission).catch(() => undefined);
    await new Promise(done => setTimeout(done, 300));
    await site.reopen();
    await cut;
    const resumed = (await status(store, first.plan_id)).value;
    expect(resumed.records.done).toBeGreaterThanOrEqual(started.records.done);
    expect(resumed.records).toEqual({ done: await people(store), total: 520 });
    await expectWrites(store, first.plan_id, resumed.records.done);
    expect((await apply(store, first.plan_id)).value).toMatchObject({ state: 'applied', done: true, records: { done: 520, total: 520 } });
    expect(await people(store)).toBe(520);
    expect(await statusOf(store, 0)).toBe('unsubscribed');
    expect([await statusOf(store, inside), await statusOf(store, outside)]).toEqual(['unsubscribed', 'unsubscribed']);
    expect((await store.rows('SELECT count(*) n FROM audience_import_observations'))[0].n).toBe(520);
    await expectReaders(store, first.plan_id, [inside, outside]);

    // A later export that still lists them as readers, before the owner has said a word about it, takes nobody off and signs nobody up.
    const later = (await plan(store, [subscribed([...range(0, 500), ...range(520, 523)].filter(n => n !== 7)), unsubscribed([7])])).value;
    expect(later).toMatchObject({ counts: { created: 3, subscribed: 0, not_subscribed: 3 }, owner_questions: { open: 1, people_waiting: 3 } });
    // What the owner said last time about this file does not reach the agent: every question is open.
    expect(later.owner_questions.groups[0].statements.every((item: any) => item.answer === 'no answer')).toBe(true);
    expect((await site.api('/api/audience/import-plans')).plans.find((item: any) => item.id === later.plan_id)).toMatchObject({ answers: null, groups: [{ accepted: false }] });
    expect((await apply(store, later.plan_id)).value.state).toBe('applied');
    expect([await statusOf(store, inside), await statusOf(store, outside), await statusOf(store, 7), await statusOf(store, 9)]).toEqual(['unsubscribed', 'unsubscribed', 'unsubscribed', 'subscribed']);

    // Undo takes everybody back but the person who unsubscribed since, and keeps every opt-out, also of people it removes.
    expect((await apply(store, later.plan_id, true)).value).toMatchObject({ state: 'undone' });
    expect((await apply(store, first.plan_id, true)).value).toMatchObject({ state: 'undone', kept: { changed_by_a_person: 1 } });
    expect(await store.rows('SELECT email,email_status FROM contacts')).toEqual([{ email: reader(inside), email_status: 'unsubscribed' }]);
    const before = await audience(store);
    const again = (await plan(store, files)).value;
    expect(again.plan_id).not.toBe(first.plan_id);
    expect(again).toMatchObject({ state: 'planned', counts: { created: 519, updated: 1, duplicates: 2, rejected: 0, subscribed: 496, unsubscribed: 24 } });
    expect(await audience(store)).toEqual(before);

    // Either start can win, and a second admitted call can also continue the same import.
    const both = await Promise.all([start(store, again.plan_id), start(store, again.plan_id)]);
    expect(new Set(both.map(call => call.idempotency_key)).size).toBe(2);
    for (const call of both) await checkStart(store, again.plan_id, call);
    const accepted = both.filter(call => !call.refused);
    expect(accepted.length).toBeGreaterThan(0);
    // Before any continuation, every write must be accounted for by a successful reply.
    const done = Math.max(...accepted.map(call => call.value.records.done));
    await expectWrites(store, again.plan_id, done);
    const prior = before.reduce((sum, row) => sum + row.observations, 0);
    expect((await store.rows('SELECT count(*) n FROM audience_import_observations'))[0].n).toBe(prior + done);
    expect((await status(store, again.plan_id)).value).toMatchObject({ records: { done, total: 520 }, holds_now: { people: done } });
    expect((await apply(store, again.plan_id)).value).toMatchObject({ state: 'applied', done: true, records: { done: 520, total: 520 } });
    expect((await status(store, again.plan_id)).value).toMatchObject({ state: 'applied', holds_now: { people: 520, subscribed: 496, unsubscribed: 24 } });
    expect(await people(store)).toBe(520);
    await expectReaders(store, again.plan_id, [inside, outside, 7], before);
    expect((await apply(store, again.plan_id, true)).value).toMatchObject({ state: 'undone', done: true });
    await expectWrites(store, again.plan_id, 0);
    expect(await audience(store)).toEqual(before);
    expect(await store.rows("SELECT count(DISTINCT destination_hash) stops FROM surviving_opt_outs WHERE channel='email'")).toEqual([{ stops: 24 }]);
    // Taken back while it is being started: whichever comes first, the undo ends it and nobody new stays.
    const third = (await plan(store, files)).value;
    expect(third.counts).toMatchObject({ created: 519, updated: 1, subscribed: 496, unsubscribed: 24 });
    await Promise.all([start(store, third.plan_id), new Promise(done => setTimeout(done, 150)).then(() => start(store, third.plan_id, { undo: true }))]);
    expect((await apply(store, third.plan_id, true)).value).toMatchObject({ done: true });
    expect((await status(store, third.plan_id)).value.state).toBe('undone');
    expect(await people(store)).toBe(1);
    expect(await audience(store)).toEqual(before);
    expect(code(await start(store, third.plan_id))).toBe('import_refused');
    // A plan nobody goes on with loses its files after a week, and says so.
    const forgotten = (await plan(store, files)).value;
    await site.scheduled({ scheduledTime: Date.now() + 8 * 86_400_000 });
    expect((await start(store, forgotten.plan_id)).answer.result.content[0].text).toContain('files_gone');
    // The owner withdraws a prepared import: it never starts, its files go, and the agent hears why.
    const spring = async () => (await plan(store, [{ ...subscribed(range(800, 830)), name: 'spring.csv' }])).value, withdraw = (id: string) => store.owner(`/api/audience/import-plans/${id}/withdraw`);
    const unwanted = await spring();
    await withdrawOnPage(page, store, unwanted);
    expect((await start(store, unwanted.plan_id)).answer.result.content[0].text).toContain('The owner withdrew this import');
    const ended = await store.agent('mango.data.import_status', { plan_id: unwanted.plan_id }, permission);
    expect(ended.value).toMatchObject({ state: 'undone', records: { done: 0 }, next: expect.stringContaining('Ask the owner before you send these files again.') });
    expect(await withdraw(unwanted.plan_id)).toMatchObject({ status: 200, body: { plan: { withdrawnBy: 'owner', canWithdraw: false } } });
    // The agent that prepared one withdraws it the same way.
    const own = await spring();
    expect(own.plan_id).not.toBe(unwanted.plan_id);
    expect((await apply(store, own.plan_id, true)).value).toMatchObject({ state: 'cancelled', done: true });
    const said = await store.rows("SELECT entity_id id,actor_type who FROM lifecycle_audit_entries WHERE action='import.withdrawn' ORDER BY occurred_at,rowid");
    expect(said.slice(-2)).toEqual([{ id: unwanted.plan_id, who: 'operator' }, { id: own.plan_id, who: 'agent' }]);
    // Withdrawn while it is being started: one of the two happens, whole.
    for (const pause of [0, 40, 80, 160]) {
      const raced = (await spring()).plan_id;
      const [begun, taken] = await Promise.all([start(store, raced), new Promise(done => setTimeout(done, pause)).then(() => withdraw(raced))]);
      expect([200, 409]).toContain(taken.status);
      expect(begun.refused).toBe(taken.status === 200);
      expect(await people(store)).toBe(taken.status === 200 ? 1 : 31);
      expect((await store.rows(`SELECT count(*) n FROM lifecycle_audit_entries WHERE entity_id='${raced}' AND action='${taken.status === 200 ? 'import.applied' : 'import.withdrawn'}'`))[0].n).toBe(0);
      if (taken.status === 409) expect((await apply(store, raced, true)).value).toMatchObject({ state: 'undone' });
    }
    // Nothing the agent sent stays, settled whichever way.
    for (const table of ['agent_import_plan_chunks', 'agent_import_plan_contacts', 'ik_d1_staging']) expect(await store.rows(`SELECT count(*) n FROM ${table}`)).toEqual([{ n: 0 }]);

    // A person's deletion takes the waiting plan that names them whole. A finished one keeps its counts, and a plan about others its files.
    const [finished, waiting, others] = [(await plan(store, [subscribed([600, 601])])).value, (await plan(store, [subscribed([600, 602])])).value, (await plan(store, [subscribed([603])])).value];
    expect((await apply(store, finished.plan_id)).value).toMatchObject({ state: 'applied', done: true });
    const [{ id }] = await store.rows(`SELECT id FROM contacts WHERE email='${reader(600)}'`);
    let { receipt } = await site.api(`/api/contacts/${id}`, 'DELETE');
    while (receipt.state === 'pending') ({ receipt } = await site.api(`/api/audience/erasures/${receipt.reference}/resume`, 'POST', {}));
    expect(receipt.removed).toMatchObject({ agent_import_plan_chunks: 1, agent_import_plan_contacts: 2, agent_import_plans: 1 });
    expect(code(await store.agent('mango.data.import_status', { plan_id: waiting.plan_id }, permission))).toBe('import_refused');
    expect((await status(store, finished.plan_id)).value).toMatchObject({ state: 'applied', counts: { created: 2 } });
    expect((await store.rows('SELECT fingerprint FROM agent_import_plan_chunks')).map(row => row.fingerprint)).toEqual([others.plan_id]);
    expect((await apply(store, others.plan_id)).value.state).toBe('applied');
    // An export without a sign-up time needs the time it was made. The first questions name it, and a yes without it leaves the question open.
    const undated = (await plan(store, [{ name: 'beehiiv.csv', preset: 'beehiiv', csv: `email,status\n${reader(700)},active\n${reader(701)},active\n${reader(702)},inactive\n` }])).value;
    const made = (value: any) => value.owner_questions.groups[0].statements.at(-1);
    expect(undated).toMatchObject({ counts: { unsubscribed: 1 }, owner_questions: { open: 1, people_waiting: 2 } });
    expect(made(undated)).toEqual({ statement: 'Export creation time (UTC), with the clock time, such as 2026-01-31 09:00. 2 people have no recorded time, so nobody of them is subscribed without it.', answer: 'no answer' });
    expect(await answerOnPage(page, store, undated)).toContain('the export creation time is missing. Without it 2 people come in as not subscribed. Add it below and save again.');
    expect((await planAgain(store, undated.plan_id)).value).toMatchObject({ counts: { subscribed: 0 }, owner_questions: { open: 1, people_waiting: 2, groups: [{ confirmed: false, because: 'the export creation time is missing' }] } });
    await answer(store, undated, item => ({ ...item, exportCreatedAt: '2026-01-31T09:00:00Z' }));
    const dated = (await planAgain(store, undated.plan_id)).value;
    expect(dated).toMatchObject({ counts: { subscribed: 2, unsubscribed: 1 }, owner_questions: { open: 0, people_waiting: 0 } });
    expect(made(dated).answer).toBe('2026-01-31T09:00:00Z');
    expect((await apply(store, undated.plan_id)).value.state).toBe('applied');
    // That export says nothing of what they read, so nobody counts as inactive for lacking it.
    expect((await store.agent('mango.subscribers.status', { email: reader(700) }, 'subscribers:read')).value).toMatchObject({ subscription: { state: 'subscribed' }, next_issue: { would_be_sent: true } });

    // The next export of that list asks again, beside the answers of last time.
    const nextExport = (await plan(store, [{ name: 'beehiiv-2026-02-07.csv', preset: 'beehiiv', csv: `email,status\n${reader(703)},active\n` }])).value;
    expect(nextExport).toMatchObject({ owner_questions: { open: 1, people_waiting: 1 } });
    await lastAnswersOnPage(page, store, nextExport, '2026-02-07T09:00');
    expect((await planAgain(store, nextExport.plan_id)).value).toMatchObject({ counts: { subscribed: 1 }, owner_questions: { open: 0 } });

    // A status column under another heading: the plan says that nobody's status was read, until the agent names the column.
    const kit = { name: 'kit.csv', preset: 'kit', csv: `Email Address,Subscriber State\n${reader(710)},Confirmed\n${reader(711)},Unsubscribed\n` };
    const unread = (await plan(store, [kit])).value;
    expect(unread).toMatchObject({ status_unread: ['kit.csv'], counts: { unsubscribed: 0 }, next: expect.stringContaining('do not apply this plan') });
    const named = (await plan(store, [{ ...kit, mapping: { status: 'Subscriber State' } }])).value;
    expect(named).toMatchObject({ counts: { unsubscribed: 1 }, owner_questions: { open: 1, people_waiting: 1 } });
    expect(named.status_unread).toBeUndefined();

    // An older release reads every row here when it deletes somebody, and knows only the owner's own plans.
    expect(await store.rows('SELECT count(*) n FROM audience_import_plans')).toEqual([{ n: 0 }]);
    // The owner is offered those answers in a preview of their own, but not under an earlier version of the statements.
    const offered = async () => (await store.owner('/api/audience/import-preview', { files: [subscribed([520])] }, () => '')).body.attestationSources[0];
    expect(await offered()).toMatchObject({ accepted: false, last: { answers: { brand: 'yes' } } });
    expect((await store.rows("UPDATE consent_attestations SET wording_version='mailchimp-subscribed-incumbent.v0' WHERE source_key='mailchimp-subscribed:subscribed.csv' RETURNING id")).length).toBeGreaterThan(0);
    expect((await offered()).last).toBeUndefined();
    expect(store.edge.sends).toEqual([]);
  } finally { await store.close(); }
}
