import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Populated old installation. Its completed request has expired and its
// timestamp alone cannot tell us whether the list was carried or clicked.
async function retainedRelay(site) {
  const db = await (await site.preparation()).database('DB');
  const at = Date.now(), sent = at - 3 * 86_400_000;
  await db.prepare(`INSERT INTO contacts(id,email,display_name,email_status,sms_status,created_at,updated_at)
    VALUES('retained','retained@example.test','Synthetic','subscribed','non-subscribed',?,?)`).bind(sent,at).run();
  await db.prepare(`INSERT INTO contact_email_addresses(id,contact_id,email,channel_status,created_at,updated_at)
    VALUES('retained-address','retained','retained@example.test','subscribed',?,?)`).bind(sent,at).run();
  await db.prepare(`INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,message_category,
    frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,
    occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
    VALUES('retained-proof','retained','email','retained@example.test','Garden','newsletter','Monthly','AU',
      'hosted-signup-form','/subscribe','Subscribe','v1',?,1,?,?,?)`).bind(sent,at,sent,at).run();
  await db.prepare(`INSERT INTO consent_confirmations(id,consent_evidence_id,contact_id,channel,token_digest,
    sent_at,expires_at,confirmed_at,created_at,updated_at)
    VALUES('retained-request','retained-proof','retained','email','used',?,?,?,?,?)`).bind(sent,at+1,at,sent,at).run();
  await db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
    VALUES('relay-confirm:01K00000000000000000000000:retained-proof','retained','confirmation-relay-requested',
      'Relay request',?,?,?)`).bind(sent,sent,sent).run();
  return at;
}

// Exercise the production Worker and its scheduled export. Only the network
// has a substitute. A list carry and a click elsewhere have the same wire state.
export async function relayConsent() {
  const {serveHosted} = await import(pathToFileURL(process.cwd() + '/node_modules/@runeditrun/rer/cli/hosted-output.mjs').href);
  const states = new Map(), requests = [], reads = [], events = [];
  let wrongList = false, localLink;
  const reader = 'reader@example.test', prior = 'prior@example.test';
  states.set(prior, 'confirmed');
  const site = await serveHosted(process.cwd(), {
    fixturePreparation: true,
    bindings: {MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/mail',
      MAIL_FROM: 'news@relay.example.test', MAIL_API_KEY: randomUUID(), MAIL_SUBSCRIBE_SITE_KEY: 'synthetic',
      OWNER_EMAIL: 'owner@example.test'},
    async outboundService(request) {
      const url = new URL(request.url);
      assert.equal(url.origin, 'https://relay.example.test');
      assert.equal(request.method, 'POST');
      const body = await request.json();
      if (url.pathname === '/mail') {
        assert.equal(body.to, 'control@example.test');
        localLink = new URL(/https:\/\/\S+\/consent\/confirm\/\S+/.exec(body.text)[0]);
        return new Response(null, {status: 202});
      }
      if (url.pathname === '/events') {
        events.push(body);
        return Response.json({status: 'recorded'}, {status: 201});
      }
      assert.equal(body.list, 'newsletter');
      if (url.pathname === '/api/managed-mail/subscribers/status') {
        assert.deepEqual(Object.keys(body).sort(), ['email','list']);
        reads.push(body.email);
        return Response.json({list: wrongList ? 'other' : body.list, state: states.get(body.email) ?? 'none'});
      }
      assert.equal(url.pathname, '/api/managed-mail/subscribers/confirm');
      requests.push(body.email);
      states.set(body.email, 'pending');
      return Response.json({accepted: true}, {status: 202});
    },
  });
  try {
    const retainedAt = await retainedRelay(site);
    states.set('retained@example.test', 'confirmed');
    const {disclosure} = await (await site.fetch('/subscribe/info')).json();
    const signup = async (email, relay = true) => {
      const db = await site.database('DB');
      const due = await db.prepare('SELECT max(next_at) due FROM provider_pacing').first('due');
      if (due > Date.now()) await new Promise(resolve => setTimeout(resolve, due - Date.now() + 50));
      const response = await site.fetch('/subscribe', {method: 'POST', headers: {Origin: site.origin,
        'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.55'},
        body: JSON.stringify({email, consent: true, disclosure, ...(relay ? {'cf-turnstile-response': randomUUID()} : {})})});
      assert.equal(response.status, 202);
    };
    const cron = async () => (await site.preparation()).scheduled({scheduledTime: Date.now() + 86_400_000, cron: '* * * * *'});
    const snapshot = async () => (await site.database('DB')).prepare(`SELECT c.email_status, a.channel_status,
      e.confirmed_at evidence, k.confirmed_at proof,
      (SELECT count(*) FROM signup_report_days) days,
      (SELECT count(*) FROM surviving_opt_outs) blocks,
      (SELECT count(*) FROM contact_history WHERE kind='opt-out') withdrawals
      FROM contacts c JOIN contact_email_addresses a ON a.contact_id=c.id
      JOIN consent_evidence e ON e.contact_id=c.id JOIN consent_confirmations k ON k.consent_evidence_id=e.id
      WHERE a.email=?`).bind(reader).first();
    await signup(reader);
    await cron();
    const pending = {email_status:'pending', channel_status:'pending', evidence:null, proof:null, days:0, blocks:0, withdrawals:0};
    assert.deepEqual(await snapshot(), pending);
    states.set(reader, 'confirmed');
    await cron();
    await cron();
    assert.deepEqual(await snapshot(), pending);
    await signup(prior);
    assert.deepEqual(requests, [reader]);
    assert.equal(reads.filter(email => email === reader).length, 4);
    assert.equal(reads.filter(email => email === prior).length, 1);
    const priorState = await (await site.database('DB')).prepare(
      'SELECT email_status FROM contacts WHERE email=?').bind(prior).first('email_status');
    assert.equal(priorState, 'pending');
    await site.rebind([]);
    states.set(reader, 'unsubscribed');
    wrongList = true;
    await cron();
    assert.deepEqual(await snapshot(), pending);
    wrongList = false;
    await cron();
    const withdrawn = {...pending, email_status:'unsubscribed', channel_status:'unsubscribed', blocks:1, withdrawals:1};
    assert.deepEqual(await snapshot(), withdrawn);
    await cron();
    states.set(reader, 'confirmed');
    await cron();
    assert.deepEqual(await snapshot(), withdrawn);
    const db = await site.database('DB');
    assert.equal(await db.prepare('SELECT count(*) n FROM signup_form_captures WHERE confirmed_at IS NOT NULL').first('n'), 0);
    assert.equal(await db.prepare("SELECT count(*) n FROM contact_history WHERE kind IN ('consent-confirmed','resubscribed')").first('n'), 0);
    assert.equal(await db.prepare('SELECT count(*) n FROM audience_portable_hashes JOIN surviving_opt_outs USING(destination_hash)').first('n'), 1);
    assert.equal(events.length, 0);
    states.set('retained@example.test', 'unsubscribed');
    await cron();
    await cron();
    const retained = await db.prepare(`SELECT c.email_status,a.channel_status,e.confirmed_at evidence,k.confirmed_at proof,
      (SELECT count(*) FROM contact_history WHERE contact_id=c.id AND kind='opt-out') withdrawals
      FROM contacts c JOIN contact_email_addresses a ON a.contact_id=c.id
      JOIN consent_evidence e ON e.contact_id=c.id JOIN consent_confirmations k ON k.consent_evidence_id=e.id
      WHERE c.id='retained'`).first();
    assert.deepEqual(retained, {email_status:'unsubscribed',channel_status:'unsubscribed',
      evidence:retainedAt,proof:retainedAt,withdrawals:1});
    assert.equal(events.length, 0);

    // An independent Mango token proves only its own request, even when
    // storage survives a change of sender configuration and a restart.
    const restore = await site.rebind(['MAIL_SUBSCRIBE_SITE_KEY']);
    await signup('control@example.test', false);
    assert.ok(localLink && localLink.origin === site.origin);
    await restore();
    const confirm = () => site.fetch(localLink.pathname, {method:'POST', body:JSON.stringify({confirm:true}),
      headers:{Origin:site.origin,'Content-Type':'application/json'}});
    assert.equal((await site.fetch(localLink.pathname)).status, 200);
    assert.equal((await confirm()).status, 200);
    assert.equal((await confirm()).status, 410);
    await cron();
    await cron();
    assert.deepEqual(await snapshot(), {...withdrawn, days:1, blocks:2, withdrawals:2});
    assert.equal(events.length, 1);
    assert.equal(events[0].type, 'site.confirmed_signup');
    assert.deepEqual(requests, [reader]);

    // Another request was pending at preflight. A later confirmation of
    // that older request still supplies only the same list-level state.
    const other = 'other@example.test';
    states.set(other, 'pending');
    await signup(other);
    states.set(other, 'confirmed');
    await cron();
    await cron();
    const current = await site.database('DB');
    const status = email => current.prepare(`SELECT a.channel_status,c.email_status,e.confirmed_at
      FROM contacts c JOIN contact_email_addresses a ON a.contact_id=c.id
      JOIN consent_evidence e ON e.contact_id=c.id WHERE a.email=?`).bind(email).first();
    assert.deepEqual(await status(other), {channel_status:'pending',email_status:'pending',confirmed_at:null});
    const blocked = 'blocked@example.test';
    states.set(blocked, 'unsubscribed');
    await signup(blocked);
    await cron();
    assert.deepEqual(await status(blocked), {channel_status:'unsubscribed',email_status:'unsubscribed',confirmed_at:null});
    assert.equal(events.length, 1);
    assert.deepEqual(requests, [reader,other]);
  } finally { await site.close(); }
}
