import {expect} from '@playwright/test';
import {consentEvidence} from '../move-in/support';
import {providerEdge} from './edge';
import {eventSigner} from './sendgrid-events';
import {onlyHeld, recordStops, theyStopped} from './company-stops';
import {approve, draftCampaign, installation, json, sender} from './harness';

const minute = 60_000, day = 86_400_000;
const at = (name: string) => `${name}@example.test`;

/** Newsletters as the company's own domain, on the built Worker, with a relay that keeps the published contract. */
export async function companyMail(builtWorker: string) {
  const edge = await providerEdge({companyMail: true}), relay = edge.company!;
  const site = await installation(edge, eventSigner(), {managed: 'tool', builtWorker});
  try {
    const cookie = await site.open();
    await json(await site.call('/api/settings/sender', {method: 'PUT', cookie, body: sender}), 200);
    const post = async (path: string, body?: object, status = 200) => json(await site.call(path, {method: 'POST', cookie, body}), status);
    const later = async (advanceMs: number) => {
      const clock = await site.control('/_golive/clock', {advanceMs});
      relay.now = clock.now;
      return clock;
    };
    const cron = () => site.control('/_golive/cron');
    const started = (await later(0)).now as number;
    const carry = async (preset: string, names: string[], csv?: string) => {
      const confirmed = new Date(started - 30 * day).toISOString();
      const {fingerprint} = await post('/api/audience/import-preview', {consent: consentEvidence, files: [{name: `${preset}.csv`, preset,
        csv: csv ?? ['email,OPTIN_TIME,CONFIRM_TIME', ...names.map(name => `${at(name)},${confirmed},${confirmed}`)].join('\n')}]});
      let {job} = await post('/api/audience/imports', {fingerprint});
      while (['queued', 'applying'].includes(job.state)) ({job} = await post(`/api/audience/imports/${job.id}/resume`, {}));
      expect(job.state).toBe('completed');
    };
    const spring = ['abe', 'ada', 'ben', 'cam', 'dee', 'eve', 'gone'], stopped = ['fay', 'gil', 'hal'], paused = ['ivy', 'jon'];
    await carry('csv-subscribed', ['reader', 'kim', ...spring, ...stopped, ...paused]);
    await carry('csv-unsubscribed', ['left']);
    await recordStops(site, cookie, started, carry);
    for (const name of ['reader', 'kim']) edge.relaySubscribers.states.set(`newsletter:${at(name)}`, 'confirmed');

    const draft = async (name: string, names: string[]) => {
      const due = new Date((await later(0)).now + 10 * minute);
      return {...await draftCampaign(site, cookie, name, names.map(at), due), due};
    };
    type Draft = Awaited<ReturnType<typeof draft>>;
    const check = async (campaign: Draft) => (await post(`/api/campaigns/${campaign.campaignId}/checks`, {revisionId: campaign.revisionId}))
      .checks.find((item: any) => item.kind === 'company-mail.outside');
    const people = (campaign: Draft) => site.rows(`SELECT destination,transport_disposition AS state,skip_reason AS skipped,last_error_code AS waits,
      lease_token IS NOT NULL AS busy,next_attempt_at AS next FROM recipient_steps WHERE campaign_id='${campaign.campaignId}' ORDER BY destination`);
    /** Runs the Cron, then waits until the queue holds nobody: each person has an outcome or a recorded reason to wait. */
    const run = async (campaign: Draft) => {
      await cron();
      let rows: Awaited<ReturnType<typeof people>> = [];
      await expect.poll(async () => {
        rows = await people(campaign);
        const {now} = await later(0);
        return rows.length ? rows.filter(row => row.busy || (row.state === 'queued' && (!/^(company-mail-|sender-verification:relay-)/.test(row.waits ?? '') || row.next <= now))).map(row => JSON.stringify(row)) : ['nobody yet'];
      }, {timeout: 60_000, intervals: [250]}).toEqual([]);
      return Object.fromEntries(rows.map(row => [row.destination.split('@')[0], row.state === 'queued' ? row.waits : row.skipped ?? row.state]));
    };
    const reach = async (campaign: Draft) => { const {now} = await later(0); if (now <= campaign.due.getTime()) await later(campaign.due.getTime() - now + 1000); };
    const notices = async (campaign: Draft) => (await site.rows(`SELECT reason FROM campaign_channel_pauses WHERE campaign_id='${campaign.campaignId}' AND resumed_at IS NULL`)).map(row => row.reason);
    const mailTo = (name: string) => relay.mail.filter(mail => mail.to === at(name));

    // Off: the draft stays a draft and says what only the owner can do. Confirmed readers never needed the switch.
    const outside = await draft('Spring letter', ['reader', 'left', ...spring]);
    expect(await check(outside)).toMatchObject({status: 'blocked', blocking: true, detail: expect.stringContaining('Mail to customers and prospects')});
    const refusal = await site.call(`/api/campaigns/${outside.campaignId}/approve`, {method: 'POST', cookie, body: {revisionId: outside.revisionId, idempotencyKey: `approve-${outside.revisionId}`}});
    expect(refusal.status).toBe(409);
    const list = await draft('Readers only', ['reader']);
    await approve(site, cookie, list);
    await reach(list);
    expect(await run(list)).toEqual({reader: 'accepted'});
    expect(relay.mail).toMatchObject([{route: 'list', to: at('reader')}]);
    // The relay adds the footer and the unsubscribe link, so Mango's own stay out of both parts.
    expect(relay.mail[0].body).toMatchObject({list: 'newsletter', text: expect.stringContaining('spring beds')});
    expect(JSON.stringify(relay.mail[0].body)).not.toMatch(/unsubscribe|Market Lane/i);
    // The first connection hands over the people who said stop themselves, and nobody who is only held back in Mango.
    expect(relay.given().sort()).toEqual(['left', ...theyStopped].map(at).sort());

    // On: Mango's own opt-outs were given before any mail, and the relay's are honoured before a send.
    relay.outside = 'on';
    // Both left through the relay's own link. Abe's send meets the refusal; Mango reads Gone's opt-out before trying.
    relay.leave(at('abe'));
    relay.leave(at('gone'));
    await later(2 * minute);
    const letter = await draft('Spring letter again', ['kim', 'left', ...spring, ...theyStopped, ...onlyHeld]);
    // A relay answer slower than 15 seconds leaves the switch unknown, and Mango then asks to check again.
    await expect.poll(() => check(letter), {timeout: 60_000}).toMatchObject({status: 'passed'});
    await approve(site, cookie, letter);
    // The replies for Ada and Ben are lost, and the relay's hour fills part way through the list. A machine too busy to
    // answer anyone else within 15 seconds loses that reply too, and the outcome below then names them.
    relay.lose.set(at('ada'), 1).set(at('ben'), 1);
    relay.room = 5; // One of them is the email that tells the operator of the lost replies.
    await reach(letter);
    // Two lost replies in a row hold everybody behind them on that route for five minutes. Kim's route goes on.
    expect(await run(letter)).toMatchObject({kim: 'accepted', ada: 'handoff-unknown', ben: 'handoff-unknown', cam: 'company-mail-relay', dee: 'company-mail-relay', eve: 'company-mail-relay'});
    expect(relay.mail.filter(mail => mail.messageKey === `campaign:${letter.campaignId}`)).toHaveLength(3);
    await later(6 * minute);
    const first = await run(letter);
    expect(relay.calls.findIndex(call => call.path.endsWith('opt-outs') && call.body.opt_outs.some((stop: {email: string}) => stop.email === at('left'))))
      .toBeLessThan(relay.calls.findIndex(call => /mail$|send$/.test(call.path)));
    expect(relay.mail.filter(mail => mail.messageKey === `campaign:${letter.campaignId}`)).toHaveLength(5);
    // By now Mango has read that Gone left at the relay, and closes that copy without asking.
    expect(first).toMatchObject({kim: 'accepted', ada: 'handoff-unknown', ben: 'handoff-unknown', eve: 'company-mail-limit', gone: 'failed'});
    expect(relay.requests.filter(request => request.to === at('gone'))).toEqual([]);
    expect(relay.requests.filter(request => request.status === 429)).toHaveLength(1);
    // Before the hour opens nothing is asked again, whatever the Cron does.
    const asked = relay.requests.length;
    await later(10 * minute);
    await run(letter);
    expect(relay.requests).toHaveLength(asked);
    // The relay lost Ada's mail, which frees her key: the same request again would be a second mail. It is never made.
    relay.outcomes.set(mailTo('ada')[0].messageId, {outcome: 'unconfirmed'});
    relay.room = Infinity;
    await later(25 * minute);
    await run(letter);
    await later(20 * minute);
    const settled = await run(letter);
    expect(settled).toMatchObject({kim: 'accepted', ada: 'handoff-unknown', ben: 'handoff-unknown', cam: 'accepted', dee: 'accepted', eve: 'accepted'});
    // Everybody once, under the campaign's one key, by the route their subscription decides.
    // Each carries the reader's own one-click link, or the relay would take it for a sign-in or receipt.
    for (const name of ['ada', 'ben', 'cam', 'dee', 'eve']) expect(mailTo(name)).toMatchObject([{route: 'outside', messageKey: `campaign:${letter.campaignId}`,
      body: {listUnsubscribe: expect.stringMatching(/^<https:\/\/[^<>\s]+\/unsubscribe\/one-click\/[^<>\s]+>$/), listUnsubscribePost: true}}]);
    expect(new Set(['ada', 'ben', 'cam', 'dee', 'eve'].map(name => mailTo(name)[0].body.listUnsubscribe)).size).toBe(5);
    for (const name of ['ada', 'ben']) expect(relay.requests.filter(request => request.to === at(name))).toHaveLength(1);
    expect(mailTo('kim').map(mail => mail.route)).toEqual(['list']);
    expect(['abe', 'gone', 'left', ...theyStopped, ...onlyHeld].flatMap(mailTo)).toEqual([]);
    const status = async (name: string) => (await site.rows(`SELECT email_status AS status FROM contacts WHERE email='${at(name)}'`))[0].status;
    for (const name of ['abe', 'gone']) expect(await status(name)).toBe('unsubscribed');
    // The provider taking it is still not delivery, and a refusal after acceptance is a failure that is never sent again.
    // Everyone on the list shares one messageId, so only a mail's own sendId says that it was Kim's.
    relay.outcomes.set(mailTo('cam')[0].messageId, {outcome: 'handed_on'}).set(mailTo('dee')[0].messageId, {outcome: 'refused', reason: 'business_mail_recipient_opted_out'})
      .set(mailTo('kim')[0].sendId, {outcome: 'refused', reason: 'provider_refused'});
    await later(2 * minute);
    await cron();
    expect(await run(letter)).toMatchObject({cam: 'accepted', dee: 'failed', kim: 'failed'});
    expect(await site.rows("SELECT id FROM delivery_facts WHERE kind='delivered'")).toEqual([]);
    expect(await status('dee')).toBe('unsubscribed');
    expect(await status('kim')).toBe('subscribed');
    for (const name of ['dee', 'kim']) expect(mailTo(name)).toHaveLength(1);

    // A person who leaves in Mango is given to the relay by the next Cron, and an opted-out list reader gets nothing more.
    const [{id}] = await site.rows(`SELECT id FROM contacts WHERE email='${at('reader')}'`);
    const {url} = await site.control('/_golive/unsubscribe-link', {contactId: id});
    expect((await fetch(site.local(url), {method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body: 'List-Unsubscribe=One-Click'})).status).toBe(200);
    await later(minute);
    await cron();
    // With the moment they said it, not the later one it was given, so it ends no yes from in between.
    const [{said}] = await site.rows(`SELECT occurred_at AS said FROM contact_history WHERE contact_id='${id}' AND kind='opt-out'`);
    expect(relay.optedOut.get(at('reader'))).toBe(said);

    // Somebody given long ago had said it once more soon after, and another tool passes that on only now.
    const {key} = await post('/agents/api/keys', {name: 'Stops', access: 'work', days: 30}, 201);
    const [{once}] = await site.rows(`SELECT h.occurred_at AS once FROM contact_history h JOIN contacts c ON c.id=h.contact_id WHERE c.email='${at('told-owner')}' AND h.kind='opt-out'`);
    const repeated = once + 1000, stops = [{email: at('told-owner'), at: new Date(repeated).toISOString(), said_to: 'Another tool'}];
    const taken = await json(await site.call('/mcp', {method: 'POST', headers: {Authorization: `Bearer ${key.token}`, Accept: 'application/json, text/event-stream'},
      body: {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'mango.stops.take', arguments: {stops, idempotency_key: crypto.randomUUID()}}}}), 200);
    expect(taken.result?.structuredContent, JSON.stringify(taken)).toMatchObject({taken: 1});
    await later(minute);
    await cron();
    expect(relay.optedOut.get(at('told-owner'))).toBe(repeated);

    // Only a subscription confirmed afterwards opens the list again, and never the outside route. Left had stopped in
    // Mango; Zoe had stopped in another of the company's tools, which Mango first hears of after the confirmation.
    relay.leave(at('zoe'));
    const back = ['left', 'zoe'], {disclosure} = await json(await site.call('/subscribe/info'), 200);
    for (const [index, name] of back.entries()) {
      await json(await site.call('/subscribe', {method: 'POST', headers: {'CF-Connecting-IP': `198.51.100.4${index}`},
        body: {email: at(name), consent: true, disclosure, 'cf-turnstile-response': `${name}-again`}}), 202);
      edge.relaySubscribers.states.set(`newsletter:${at(name)}`, 'confirmed');
      await later(2 * minute);
    }
    for (let tick = 0; tick < 3; tick++) { await cron(); await later(minute); }
    for (const name of back) expect(await status(name)).toBe('subscribed');
    const again = await draft('Welcome back', back);
    await approve(site, cookie, again);
    await reach(again);
    expect(await run(again)).toEqual({left: 'accepted', zoe: 'accepted'});
    for (const name of back) expect(mailTo(name).map(mail => mail.route)).toEqual(['list']);
    // Each stop is given once, and only the one that was said again is given again.
    expect(relay.given().sort()).toEqual(['left', 'reader', 'told-owner', ...theyStopped].map(at).sort());

    // The relay takes an accented domain as xn--, and its answer about that spelling holds for the person Mango knows.
    const accented = ['una', 'uwe'].map(name => ({held: `${name}@b\u00fccher.example`, mailed: `${name}@xn--bcher-kva.example`}));
    const proof = new Date(started - 30 * day).toISOString();
    await carry('csv-subscribed', [], ['email,OPTIN_TIME,CONFIRM_TIME', ...accented.map(({held}) => `${held},${proof},${proof}`)].join('\n'));
    await later(minute);
    relay.leave(accented[1].mailed);
    const due = new Date((await later(0)).now + 10 * minute);
    const spelled = {...await draftCampaign(site, cookie, 'Accented letter', accented.map(({held}) => held), due), due};
    await approve(site, cookie, spelled);
    await reach(spelled);
    expect(await run(spelled)).toEqual({una: 'accepted', uwe: 'channel-not-subscribed'});
    expect(relay.mail.filter(mail => mail.to.includes('cher'))).toMatchObject([{route: 'outside', to: accented[0].mailed}]);
    await later(2 * minute);
    await cron();
    await expect.poll(() => site.rows(`SELECT email_status AS status FROM contacts WHERE email='${accented[1].held}'`), {timeout: 30_000}).toEqual([{status: 'unsubscribed'}]);

    // Stop part way: the people still queued, and the one whose reply never came, are not asked for again.
    const stop = await draft('Stopped letter', stopped);
    await approve(site, cookie, stop);
    relay.room = 1;
    relay.lose.set(at('fay'), 99).set(at('gil'), 99).set(at('hal'), 99);
    await reach(stop);
    expect(Object.values(await run(stop)).sort()).toEqual(['company-mail-limit', 'company-mail-limit', 'handoff-unknown']);
    await post(`/api/campaigns/${stop.campaignId}/cancel`);
    const atStop = relay.requests.length;
    relay.room = Infinity;
    relay.lose.clear();
    for (const wait of [40 * minute, 40 * minute]) { await later(wait); await run(stop); }
    expect(relay.requests.length).toBe(atStop);

    // Turned off after approval: everyone waits, the campaign says why, and turning it on again carries on.
    const wait = await draft('Waiting letter', paused);
    await approve(site, cookie, wait);
    relay.outside = 'off';
    await reach(wait);
    expect(await run(wait)).toEqual({ivy: 'company-mail-off', jon: 'company-mail-off'});
    expect(await notices(wait)).toEqual(['company-mail-off']);
    expect([...mailTo('ivy'), ...mailTo('jon')]).toEqual([]);
    // The same people also wait while the Business is stopped.
    relay.outside = 'on';
    relay.stopped = true;
    await later(16 * minute);
    await run(wait);
    expect(await notices(wait)).toContain('company-mail-key');
    expect([...mailTo('ivy'), ...mailTo('jon')]).toEqual([]);
    relay.stopped = false;
    await later(16 * minute);
    await cron();
    expect(await run(wait)).toEqual({ivy: 'accepted', jon: 'accepted'});
    expect([...mailTo('ivy'), ...mailTo('jon')]).toHaveLength(2);
    expect(await notices(wait)).toEqual([]);
    expect(edge.unexpected).toEqual([]);
  } finally { await site.runtime.close(); await edge.close(); }
}
