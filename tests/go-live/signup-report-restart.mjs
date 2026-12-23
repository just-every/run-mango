import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

// Production output, disposable native D1 and the actual scheduled export.
// Seed only the old consent evidence. Its cursor never saw the relay's acknowledgement.
export async function signupReportRestart() {
  const {serveHosted} = await import(pathToFileURL(process.cwd() + '/node_modules/@runeditrun/rer/cli/hosted-output.mjs').href);
  const relay = randomUUID();
  const oldKey = 'optin-' + createHash('sha256').update('prior-contact').digest('base64url');
  const legacy = JSON.stringify({type: 'site.confirmed_signup', idempotency_key: oldKey});
  const receipts = new Map([[oldKey, legacy]]);
  const attempts = [];
  let link;
  const site = await serveHosted(process.cwd(), {
    fixturePreparation: true,
    bindings: {MAIL_PROVIDER: 'rer', MAIL_RELAY_URL: 'https://relay.example.test/mail',
      MAIL_FROM: 'news@relay.example.test', MAIL_API_KEY: relay, OWNER_EMAIL: 'owner@example.test'},
    async outboundService(request) {
      const url = new URL(request.url);
      assert.ok(url.origin === 'https://relay.example.test' && request.method === 'POST');
      assert.ok(request.headers.get('authorization') === 'Bearer ' + relay);
      const raw = await request.text(), body = JSON.parse(raw);
      if (url.pathname === '/mail') {
        link = new URL(/https:\/\/\S+\/consent\/confirm\/\S+/.exec(body.text)[0]);
        return new Response(null, {status: 202});
      }
      assert.equal(url.pathname, '/events');
      const key = body.idempotency_key;
      const status = !receipts.has(key) ? 201 : receipts.get(key) === raw ? 200 : 409;
      attempts.push(status);
      if (status === 201) {
        receipts.set(key, raw);
        // Recorded, but a gateway failure hides the acknowledgement.
        return Response.json({code: 'gateway_error'}, {status: 503});
      }
      return Response.json({status: status === 200 ? 'duplicate' : 'conflict'}, {status});
    },
  });
  try {
    const db = await (await site.preparation()).database('DB');
    const at = Date.now();
    await db.prepare(`INSERT INTO contacts(id,display_name,email_status,sms_status,created_at,updated_at)
      VALUES('prior-contact','Synthetic','subscribed','non-subscribed',?,?)`).bind(at, at).run();
    await db.prepare(`INSERT INTO consent_evidence(id,contact_id,channel,brand_or_legal_sender,message_category,
      frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,
      occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
      VALUES('prior-proof','prior-contact','email','Garden','news','Monthly','AU','hosted-signup-form',
        '/subscribe','Subscribe','v1',?,1,?,?,?)`).bind(at, at, at, at).run();
    await db.prepare(`INSERT INTO consent_confirmations(id,consent_evidence_id,contact_id,channel,token_digest,
      sent_at,expires_at,confirmed_at,created_at,updated_at)
      VALUES('prior','prior-proof','prior-contact','email','used',?,?,?,?,?)`).bind(at, at + 1, at, at, at).run();

    const {disclosure} = await (await site.fetch('/subscribe/info')).json();
    const post = (path, body) => site.fetch(path, {method: 'POST', body: JSON.stringify(body),
      headers: {Origin: site.origin, 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.55'}});
    assert.equal((await post('/subscribe', {email: 'reader@example.test', consent: true, disclosure})).status, 202);
    // The visitor has the answer before the confirmation leaves.
    for (let wait = 0; wait < 200 && !link; wait++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(link && link.origin === site.origin);
    assert.equal((await post(link.pathname, {confirm: true})).status, 200);
    const confirmed = await db.prepare("SELECT confirmed_at FROM consent_confirmations WHERE id <> 'prior'").first('confirmed_at');
    const cron = async () => (await site.preparation()).scheduled({scheduledTime: Date.now() + 86_400_000, cron: '* * * * *'});
    await cron();
    assert.deepEqual(attempts, [200, 201]);
    await site.rebind([]);
    await cron();
    await cron();
    assert.deepEqual(attempts, [200, 201, 200]);
    assert.equal(receipts.size, 2);
    assert.equal(JSON.parse([...receipts.values()][1]).source_day, new Date(confirmed).toISOString().slice(0, 10));
  } finally { await site.close(); }
}
