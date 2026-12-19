/** Company numbers (platform mail-relay.md "Numbers"): with MAIL_PROVIDER=rer each confirmed email opt-in is reported to the
 * Business once, as `site.confirmed_signup`, through `new URL('events', MAIL_RELAY_URL)`. The consent records are the outbox:
 * one cursor row (migration 0120) marks the last record the relay accepted, so a refused, paused or failed report is sent
 * again on a later tick with the same key. The key is a hash of the contact id, so a contact's re-confirmation or second
 * list repeats it and the relay answers 200 duplicate. Only a completed Mango confirmation (including a relay read-back) qualifies.
 * An imported confirmation time is consent history even when it falls after the cursor. Nothing else is sent:
 * no address, no list, no contact id. */
export type SignupReportRelay = { apiKey: string; relayUrl: string };

// Shares one scheduled invocation's subrequests (50 on Workers Free) with the other Cron consumers.
const reportsPerTick = 10;
// A confirmation is written with its own clock before it commits; read a minute behind so none lands behind the cursor.
const settleMs = 60_000;

async function signupKey(contactId: string) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contactId)));
  return `optin-${btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
}

async function report(relay: SignupReportRelay, idempotencyKey: string) {
  try {
    const response = await fetch(new URL('events', relay.relayUrl), {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${relay.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'site.confirmed_signup', idempotency_key: idempotencyKey }),
    });
    const read = await response.json().catch(() => null) as { code?: unknown } | null;
    return { status: response.status, code: typeof read?.code === 'string' && /^[a-z0-9_]{1,80}$/.test(read.code) ? read.code : null };
  } catch (error) {
    return { status: null, code: `transport_${error instanceof Error ? error.name : typeof error}` };
  }
}

export async function reportConfirmedSignups(db: D1Database, relay: SignupReportRelay, now: number) {
  const cursor = await db.prepare('SELECT confirmed_at AS at, consent_evidence_id AS id FROM signup_report_cursor WHERE id=1')
    .first<{ at: number; id: string }>();
  if (!cursor) throw new Error('signup_report_cursor has no row; migration 0120 seeds it.');
  const { results } = await db.prepare(`SELECT id, contact_id AS contactId, confirmed_at AS at FROM consent_evidence e
    WHERE channel='email' AND confirmation_required=1 AND confirmed_at>=? AND confirmed_at<=? AND (confirmed_at>? OR id>?)
      AND EXISTS (SELECT 1 FROM consent_confirmations c WHERE c.consent_evidence_id=e.id
        AND c.channel='email' AND c.confirmed_at IS NOT NULL)
    ORDER BY confirmed_at, id LIMIT ${reportsPerTick}`).bind(cursor.at, now - settleMs, cursor.at, cursor.id)
    .all<{ id: string; contactId: string; at: number }>();
  let last: { id: string; at: number } | undefined, reported = 0;
  const sent = new Set<string>();
  for (const row of results) {
    if (!sent.has(row.contactId)) {
      const answer = await report(relay, await signupKey(row.contactId));
      // 201 recorded and 200 duplicate are done; anything else keeps this record for the next tick.
      if (answer.status !== 201 && answer.status !== 200) {
        console.error(JSON.stringify({ event: 'mango.signup_report_deferred', status: answer.status, code: answer.code }));
        break;
      }
      sent.add(row.contactId);
      reported++;
    }
    last = row;
  }
  if (last) await db.prepare('UPDATE signup_report_cursor SET confirmed_at=?, consent_evidence_id=? WHERE id=1').bind(last.at, last.id).run();
  return { read: results.length, reported };
}
