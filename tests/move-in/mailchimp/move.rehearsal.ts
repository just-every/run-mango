import { expect, test } from '@playwright/test';
import { writeFile } from 'node:fs/promises';
import { waitForMailBudget } from '../../campaign-results/cost-base-mail-proof';
import { mailchimpEdge, mailchimpMember } from '../../go-live/mailchimp-edge';
import { exports, welcome, writeExports } from './company';
import { importArchive, importCsv, open, presetOf, type Store } from './store';

// SCALE=1 is the whole company (about 9,000 people, ten minutes or more); the default is a tenth of it.
const scale = Number(process.env.SCALE ?? 0.1);
const statuses = async (store: Store) => Object.fromEntries((await store.rows('SELECT email_status status,count(*) n FROM contacts GROUP BY 1')).map(row => [row.status, row.n]));
const segment = (name: string, ...predicates: object[]) => ({ definition: { name, inclusion: { version: 1, operator: 'all', predicates }, exclusions: [] } });
const member = (person: { email: string; kind: string }) => mailchimpMember(person.email.toLowerCase(), person.kind === 'nonsubscribed' ? 'transactional' : person.kind);
/** The owner's own act in Settings: the key never passes through the agent. */
const link = (store: Store, mailchimp: ReturnType<typeof mailchimpEdge>) => store.owner('/api/settings/incumbent-restrictions', { dataCenter: mailchimp.dataCenter, audienceId: mailchimp.audienceId, apiKey: 'synthetic-mango-2499', consent: true }, body => body);
const tagged = (value: string) => ({ sourceType: 'contact', field: 'tags', comparator: 'eq', value });
/** The owner's own list of doubtful people goes in beside the audience, as people who may not be mailed. */
const files = (audience: Record<string, string>, raffle: string) => [...Object.entries(audience).map(([name, csv]) => ({ name, csv, preset: presetOf(name) })),
  { name: 'tag_xmas_raffle_2021.csv', csv: raffle, preset: 'mailchimp-non-subscribed' }];
const keep = async (name: string, store: Store) => { if (process.env.TRACE) await writeFile(`${process.env.TRACE}/${name}.json`, JSON.stringify(store.trace, null, 1)); };

test('write the invented exports', async () => { test.skip(!process.env.MAILCHIMP_FILES); await writeExports(process.env.MAILCHIMP_FILES!); });

test('the move: everyone, their tags and two years of letters, a second run, a later export and an undo', async () => {
  const company = exports(scale), mailchimp = mailchimpEdge({ members: company.everyone.map(member) }), store = await open({ mailchimp });
  try {
    const all = (kind: string) => company.everyone.filter(person => person.kind === kind).length, doubtful = company.everyone.filter(person => person.raffle).length;
    const expected = { subscribed: all('subscribed') - doubtful, 'non-subscribed': all('nonsubscribed') + doubtful, unsubscribed: all('unsubscribed'), suppressed: all('cleaned') };
    // The first thing anyone tries is the whole ZIP. At full size it holds too much, and says what to take out.
    const whole = await importZip(store, company.full());
    if (whole) expect(whole).toMatch(/reports\/granular_activity|four Mailchimp presets/);
    const first = await importCsv(store, files(company.audience, company.raffle));
    expect(first.preview.body.counts).toMatchObject({ rejected: 0, created: company.everyone.length });
    expect(await statuses(store)).toEqual(expected);

    // The whole audience is compared with Mailchimp in one request, and nothing is written there.
    expect((await link(store, mailchimp)).body).toEqual({ connected: true, synchronized: true });
    expect(mailchimp.requests.filter(call => call.method !== 'GET')).toEqual([]);
    expect(await statuses(store)).toEqual(expected);

    const vip = company.everyone.filter(person => person.tags.includes('VIP')).length, gifts = company.everyone.filter(person => person.tags.includes('Gift buyer, Christmas')).length;
    const cakes = company.everyone.filter(person => person.cooks.includes('Cakes\\, pastry')).length;
    const count = async (name: string, predicate: object) => (await store.agent('mango.segments.preview', segment(name, predicate), 'segments:read', value => ({ member_count: value.member_count, eligible_count: value.eligible_count, exclusions: value.audience_exclusions }))).value;
    // Everyone who may be mailed can be: an audience export carries no engagement, so nobody is called dormant for lacking it.
    const vips = await count('VIP', tagged('VIP'));
    expect(vips).toMatchObject({ member_count: vip, eligible_count: company.everyone.filter(person => person.tags.includes('VIP') && person.kind === 'subscribed' && !person.raffle).length });
    if (scale <= 0.1) {
      expect((await count('Gift buyers', tagged('Gift buyer, Christmas'))).member_count).toBe(gifts);
      expect((await count('Bakers', { sourceType: 'contact', field: 'property', property: 'what do you cook?', comparator: 'contains', value: 'pastry' })).member_count).toBe(cakes);
    }

    const letters = await importArchive(store, company.contentOnly());
    expect(letters.archive.state).toBe('applied');
    // One match also brings the letter as it was sent, with the company's own links and nobody's address.
    const readLetters = await store.site.delegate('reports:read');
    const guide = { value: (await readLetters('mango.newsletter.report', { imported_only: true, search: 'gift guide' })).result.structuredContent };
    expect(JSON.stringify(guide.value)).not.toContain('@');
    const sent = company.sent.find(item => item.title === 'Gift guide 2025')!;
    expect(guide.value).toMatchObject({ imported_issue_total: 1, imported_issues: [{ title: 'Gift guide 2025', source_figures: { 'unique clicks': String(sent.clicks), 'unique opens': String(sent.opens) },
      body_html: expect.stringMatching(/\{\{displayName \| fallback: "there"\}\}[\s\S]*https:\/\/shop\.example\.test\/letters/) }] });
    // A search that still matches several letters lists them without their messages.
    const letterList = await store.agent('mango.newsletter.report', { imported_only: true, search: 'weekly letter' }, 'reports:read');
    expect(letterList.value.imported_issues.length).toBeGreaterThan(1);
    expect(letterList.value.imported_issues.some((item: object) => 'body_html' in item)).toBe(false);
    expect((await store.agent('mango.newsletter.report', {}, 'reports:read', value => ({ issue_total: value.issue_total }))).value.issue_total).toBe(0);

    // The same files again, as a form opened afresh would send them.
    const written = async () => (await store.rows('SELECT (SELECT count(*) FROM contacts) people,(SELECT count(*) FROM contact_history) history,(SELECT count(*) FROM consent_evidence) consent,(SELECT count(*) FROM move_in_content) content'))[0];
    const before = await written();
    expect((await importCsv(store, files(company.audience, company.raffle))).job.id).toBe(first.job.id);
    expect((await importArchive(store, company.contentOnly())).archive.id).toBe(letters.archive.id);
    expect(await written()).toEqual(before);
    // A later export holds the same letters: each is reported once, with the newer figures.
    expect((await importArchive(store, company.laterContent())).archive.state).toBe('applied');
    const newer = (await readLetters('mango.newsletter.report', { imported_only: true, search: 'gift guide' })).result.structuredContent;
    expect(JSON.stringify(newer)).not.toContain('@');
    expect(newer).toMatchObject({ imported_issue_total: 1, imported_issues: [{ title: 'Gift guide 2025', source_figures: { 'unique clicks': String(sent.clicks + 1) } }] });

    // Five days later: 14 people joined on the old form, 9 left and 2 bounced. One file has not changed at all.
    const later = await importCsv(store, files(company.delta, company.raffle));
    expect(later.job.state).toBe('completed');
    expect(later.preview.body.counts).toMatchObject({ created: 14, updated: company.left.length + company.bounced.length, rejected: 0 });
    expect(await statuses(store)).toEqual({ ...expected, subscribed: expected.subscribed + 14 - company.left.length - company.bounced.length,
      unsubscribed: expected.unsubscribed + company.left.length, suppressed: expected.suppressed + company.bounced.length });

    // Undo takes back the later import, then the first. Opt-outs outlive both.
    for (const job of [later.job, first.job]) {
      let body = (await store.owner(`/api/audience/imports/${job.id}/undo`, undefined, value => value.job.state)).body, steps = 1;
      while (body.job?.state === 'undoing') { body = await store.site.ownerForm(`/api/audience/imports/${job.id}/resume`).then((response: Response) => response.json()); steps++; }
      store.note('owner', 'undone', body.job?.state === 'undone', `${body.job?.state ?? body.detail} in ${steps} requests`);
      expect(body.job?.state).toBe('undone');
    }
    expect(await store.rows('SELECT count(*) n FROM contacts')).toEqual([{ n: 0 }]);
    expect((await store.rows("SELECT count(DISTINCT destination_hash) n FROM surviving_opt_outs"))[0].n).toBe(expected.unsubscribed + expected.suppressed + company.left.length + company.bounced.length);
  } finally { await keep('move', store); await store.close(); }

  async function importZip(where: Store, bytes: Uint8Array) {
    const { preview, archive } = await importArchive(where, bytes, true);
    return preview.status === 200 && !archive ? undefined : preview.body.detail as string;
  }
});

test('the next week: Thursday\'s letter goes out once, late opt-outs hold, and only new people get the welcome', async () => {
  const company = exports(0.02), readers = company.everyone.filter(person => person.kind === 'subscribed' && !person.raffle);
  const mailchimp = mailchimpEdge({ members: company.everyone.map(member) });
  const store = await open({ mailchimp }), { site, edge } = store;
  try {
    const confirm = async (pattern: RegExp) => { const text = edge.sends.at(-1)!.body.content.find((part: any) => part.type === 'text/plain').value;
      expect((await site.request(text.match(pattern)[0], { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })).status).toBe(200); };
    const marketing = (subject?: string) => edge.sends.filter((send: any) => send.body.headers?.['List-Unsubscribe'] && (!subject || send.body.subject === subject));
    const tick = () => site.scheduled({ cron: '* * * * *' });
    await importCsv(store, files(company.audience, company.raffle));
    // Owner only: the sender check, the Mailchimp key and the welcome limits.
    await site.api('/api/settings/sender/confirmation', 'POST', {}); await confirm(/https:\/\/\S+\/sender-check\/\S+/); store.note('owner', 'sender check pressed in own inbox', true, '');
    expect((await link(store, mailchimp)).status).toBe(201);
    const limits = await site.api('/api/settings/welcome'); await site.api('/api/settings/welcome', 'PUT', { expectedId: limits.id, limits: { maxContacts: 50, dailyAttempts: 100, usdCentsPerAttempt: 1, allowClicks: false } }); store.note('owner', 'welcome limits saved', true, '');

    // The welcome is written again by hand: Mailchimp's export holds no automation.
    const draft = await store.agent('mango.flows.draft', { name: 'Welcome', idempotency_key: crypto.randomUUID(),
      messages: welcome.map((item, index) => ({ subject: item.subject, preheader: 'Larch & Kettle', html: `<p>${item.words}</p>`, delay_hours: 24 * (item.after - (welcome[index - 1]?.after ?? 0)) })) }, 'flows:write', value => ({ revision_id: value.revision_id }));
    const preview = await store.agent('mango.flows.preview', { revision_id: draft.value.revision_id, max_contacts: 50, tracking_enabled: false }, 'flows:read', value => ({ blockers: value.blockers, messages: value.messages.map((message: any) => [message.subject, message.delay_hours]) }));
    expect(preview.value.blockers).toEqual([]);
    const live = await store.agent('mango.flows.activate', { ...preview.value.activation, idempotency_key: crypto.randomUUID() }, 'flows:activate', value => ({ activated: value.activated, maximum_messages: value.maximum_messages }));
    expect(live.refused).toBe(false);

    // Tuesday: someone new joins on Mango's own form and confirms. Only this person enters the welcome.
    await store.agent('mango.setup.status', {}, 'setup:read', value => ({ mail: value.mail, before_first_signup: value.before_first_signup }));
    const waited = async () => waitForMailBudget(await site.database('DB'));
    await waited();
    const { disclosure } = await site.api('/subscribe/info'), { receipt } = await site.api('/subscribe/info', 'POST', { embedded: false, medium: 'social' });
    await site.api('/subscribe', 'POST', { email: 'newcomer@example.test', consent: true, disclosure, formReceipt: receipt });
    await expect.poll(() => edge.sends.at(-1)!.to, { timeout: 10_000 }).toBe('newcomer@example.test'); await confirm(/https:\/\/\S+\/consent\/confirm\/\S+/);
    store.note('visitor', 'joins on the new form and confirms', true, '');
    await waited(); await tick();
    await expect.poll(() => marketing().map((send: any) => send.to), { timeout: 30_000 }).toEqual(['newcomer@example.test']);

    // Wednesday: the best readers, the way Imogen picks them, and the people Tomas still owes an answer.
    const best = await store.agent('mango.segments.manage', { action: 'create', ...segment('Best readers', { sourceType: 'contact', field: 'property', property: 'member_rating', comparator: 'eq', value: '5' }), idempotency_key: crypto.randomUUID() }, 'segments:write', value => ({ segment_id: value.segment_id, revision: value.revision }));
    expect(best.refused).toBe(false);
    await store.agent('mango.segments.preview', segment('Owed an answer', tagged('needs reply - T')), 'segments:read', value => ({ member_count: value.member_count }));

    // Thursday's letter greets by first name, as Mailchimp did: the owner names the property once and it reads the imported column.
    expect((await store.owner('/api/settings/properties', { key: 'first_name', label: 'First name', type: 'text' })).status).toBe(201);
    const inBrisbane = (at: number) => new Date(at + 36_000_000).toISOString().slice(0, 16), due = Math.ceil((Date.now() + 45_000) / 60_000) * 60_000;
    const letter = await store.agent('mango.issues.draft', { subject: 'Quince time', preheader: 'And Christmas hours', body_html: '<p>Hello {{first_name | fallback: there}},</p><p>Quinces are in, {{nickname | fallback: friend}}.</p>', audience_id: 'newsletter', send_at: inBrisbane(due), idempotency_key: crypto.randomUUID() }, 'campaigns:write',
      value => ({ ready: value.ready_to_schedule, blockers: value.checks?.blockers ?? value.blockers, eligible: value.audience?.eligible_count, exclusions: value.audience?.exclusions }));
    const review = (await store.agent('mango.issues.review', { campaign_id: letter.value.campaign_id }, 'campaigns:read', value => ({ ready: value.ready_to_schedule, audience: value.audience, blockers: value.blockers, advisories: value.advisories }))).value;
    // The newcomer had the welcome today, so the 24-hour limit leaves them out of this letter, and the review says so.
    expect(review.audience.eligible_count).toBe(readers.length);
    expect(JSON.stringify(review.advisories)).toContain('1 person is left out only because they were messaged too recently');
    // Nobody defined this property, so every reader would get its fallback.
    expect(JSON.stringify(review.advisories)).toContain('No reader in this audience has a value for nickname,');
    const scheduled = await store.agent('mango.issues.schedule', { campaign_id: review.campaign_id, revision_id: review.revision_id, saved_at: review.saved_at, audience_id: review.audience.id, review_digest: review.review_digest, idempotency_key: crypto.randomUUID() }, 'campaigns:send');
    expect(scheduled.refused).toBe(false);
    // One reader presses unsubscribe in an old Mailchimp letter after the export and after approval.
    const late = readers[3].email.toLowerCase(), member = mailchimp.members.find(row => row.email_address.toLowerCase() === late)!; member.status = 'unsubscribed';
    store.note('visitor', 'unsubscribes from an old Mailchimp letter after approval', true, '');
    await expect.poll(async () => { await tick(); return marketing('Quince time').length; }, { timeout: 240_000, intervals: [2_000] }).toBe(readers.length - 1);
    await tick(); await tick();
    const to = marketing('Quince time').map((send: any) => send.to.toLowerCase());
    expect(new Set(to).size).toBe(to.length);
    expect(to).not.toContain(late);
    for (const person of company.everyone.filter(row => row.raffle || row.kind !== 'subscribed')) expect(to).not.toContain(person.email.toLowerCase());
    store.note('agent', 'copies counted at the provider', true, `${to.length} letters, ${new Set(to).size} people, nobody opted out`);
    const given = new Map(readers.map(person => [person.email.toLowerCase(), String(person.row[1]) || 'there']));
    for (const send of marketing('Quince time')) expect(send.body.content.find((part: any) => part.type === 'text/plain').value).toContain(`Hello ${given.get(send.to.toLowerCase())},`);
    // A sent letter can be read back, so a company can keep it or take it elsewhere.
    expect((await store.agent('mango.issues.review', { campaign_id: letter.value.campaign_id }, 'campaigns:read', value => value.message)).value.message).toMatchObject({ subject: 'Quince time', body_html: expect.stringContaining('Quinces are in') });
    // Nobody who came across is put into the new welcome: it holds the newcomer alone.
    expect((await store.agent('mango.flows.report', { revision_id: draft.value.revision_id }, 'flows:read', value => value.steps)).value.steps[0].enrolled).toBe(1);
    // Friday: a second note to the best readers waits for the 24-hour limit, and Mango says so.
    const second = await store.agent('mango.audiences.list', { audience_id: best.value.segment_id }, 'campaigns:read', value => ({ preview: value.preview, exclusions: value.audience_exclusions }));
    expect(second.value.audience_exclusions).toEqual(expect.arrayContaining([expect.objectContaining({ reason: 'frequency-window' })]));
    await store.agent('mango.newsletter.report', { campaign_id: letter.value.campaign_id }, 'reports:read', value => value.issues[0].results);
  } finally { await keep('week', store); await store.close(); }
});
