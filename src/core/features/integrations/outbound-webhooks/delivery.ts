import { unseal } from '@/core/features/store/stripe/secrets';
import { publicWebhookHost, webhookDestination } from './destination';

const minute = 60_000;
const backlogBatch = 12;
const encoder = new TextEncoder();

type Handoff = {
  deliveryId: number; number: number; expiresAt: number; secret: string; url: string;
  eventId: string; type: string; occurredAt: number; contactId: string; details: string;
};
type Outcome = {code: string; status: number | null};

async function postEvent(event: Handoff, destination: URL, sessionKey: string): Promise<Outcome> {
  const body = JSON.stringify({version: 1, id: event.eventId, type: event.type,
    occurredAt: new Date(event.occurredAt).toISOString(), data: {contactId: event.contactId, ...JSON.parse(event.details)}});
  const timestamp = String(Math.floor(Date.now() / 1000));
  const secret = await unseal(event.secret, sessionKey);
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(timestamp + '.' + body)));
  const signature = Array.from(mac, byte => byte.toString(16).padStart(2, '0')).join('');
  if (Date.now() >= event.expiresAt) return {code: 'window_expired', status: null};
  const response = await fetch(destination, {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8_000),
    headers: {'Content-Type': 'application/json', 'Mango-Event-Id': event.eventId, 'Idempotency-Key': event.eventId,
      'Mango-Timestamp': timestamp, 'Mango-Signature': 'v1=' + signature},
    body,
  });
  await response.body?.cancel().catch(() => undefined);
  return {code: response.ok ? 'delivered' : response.status >= 300 && response.status < 400 ? 'redirect_refused' : 'http_error', status: response.status};
}

async function deliver(db: D1Database, id: number, sessionKey: string, checkHost: (host: string) => Promise<boolean>) {
  const started = Date.now();
  // The attempt number fences delayed results. The durable lease gives an
  // interrupted Worker a visible attempt and lets a future Cron retry it.
  const [claim] = await db.batch<{attempt_count: number}>([
    db.prepare(`UPDATE outbound_webhook_deliveries SET attempt_count=attempt_count+1,next_at=?
      WHERE id=? AND state='pending' AND next_at<=? AND expires_at>?
        AND NOT EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending')
      RETURNING attempt_count`).bind(started + minute, id, started, started),
    db.prepare(`INSERT INTO outbound_webhook_attempts(delivery_id,number,started_at,outcome)
      SELECT id,attempt_count,?,'started' FROM outbound_webhook_deliveries WHERE changes()=1 AND id=?`).bind(started, id),
    db.prepare(`UPDATE outbound_webhook_attempts SET outcome='interrupted',completed_at=? WHERE changes()=1
      AND delivery_id=? AND outcome='started' AND number<(SELECT attempt_count FROM outbound_webhook_deliveries WHERE id=?)`)
      .bind(started, id, id),
  ]);
  const attempt = claim.results[0]?.attempt_count;
  if (attempt === undefined) return;
  const readAuthority = db.prepare(`SELECT d.id AS deliveryId,d.attempt_count AS number,d.expires_at AS expiresAt,s.secret_cipher AS secret,s.url,
    e.id AS eventId,e.type,e.occurred_at AS occurredAt,e.contact_id AS contactId,e.detail_json AS details
    FROM outbound_webhook_deliveries d JOIN outbound_webhook_subscriptions s ON s.id=d.subscription_id
    JOIN outbound_webhook_events e ON e.id=d.event_id
    WHERE d.id=? AND d.attempt_count=? AND d.state='pending' AND d.next_at>? AND s.disabled_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending')`);
  let outcome: Outcome = {code: 'authority_changed', status: null};
  const handoff = await readAuthority.bind(id, attempt, Date.now()).first<Handoff>();
  if (handoff) {
    const destination = webhookDestination(handoff.url);
    let publicHost = false;
    try { publicHost = Boolean(destination && await checkHost(destination.hostname)); }
    catch { outcome = {code: 'dns_error', status: null}; }
    if (outcome.code !== 'dns_error' && !publicHost) outcome = {code: 'destination_refused', status: null};
    if (destination && publicHost) {
      // DNS may take seconds. Check the lease and revocation again before sending.
      const current = await readAuthority.bind(id, attempt, Date.now()).first<Handoff>();
      if (current) {
        try { outcome = await postEvent(current, destination, sessionKey); }
        catch { outcome = {code: 'delivery_error', status: null}; }
      }
    }
  }
  const finished = Date.now();
  const next = finished + Math.min(60, 2 ** (attempt - 1)) * minute;
  await db.batch([
    db.prepare(`UPDATE outbound_webhook_attempts SET completed_at=?,http_status=?,outcome=?
      WHERE delivery_id=? AND number=? AND outcome='started'`).bind(finished, outcome.status, outcome.code, id, attempt),
    db.prepare(`UPDATE outbound_webhook_deliveries SET state=CASE WHEN ?='delivered' THEN 'delivered'
      WHEN expires_at<=? THEN 'expired' ELSE 'pending' END,next_at=MIN(?,expires_at)
      WHERE id=? AND attempt_count=? AND state='pending'`).bind(outcome.code, finished, next, id, attempt),
  ]);
}

export async function deliverOutboundWebhooks(db: D1Database, sessionKey: string) {
  const now = Date.now();
  await db.batch([
    db.prepare(`UPDATE outbound_webhook_deliveries SET state='expired' WHERE state='pending' AND expires_at<=?
      AND (attempt_count=0 OR next_at<=?)`).bind(now, now),
    db.prepare(`UPDATE outbound_webhook_attempts SET completed_at=?,outcome='interrupted'
      WHERE outcome='started' AND EXISTS(SELECT 1 FROM outbound_webhook_deliveries d
        WHERE d.id=delivery_id AND (d.state='expired' OR (d.state='disabled' AND d.next_at<=?)))`).bind(now, now),
    db.prepare(`DELETE FROM outbound_webhook_events WHERE id IN
      (SELECT id FROM outbound_webhook_events WHERE queued_at<? ORDER BY queued_at LIMIT 200)`).bind(now - 30 * 24 * 60 * minute),
  ]);
  const {results} = await db.prepare(`SELECT id FROM outbound_webhook_deliveries WHERE state='pending' AND next_at<=?
    AND expires_at>? AND NOT EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending') ORDER BY next_at,id LIMIT ?`)
    .bind(now, now, backlogBatch).all<{id: number}>();
  const addresses = new Map<string, Promise<boolean>>();
  const checkHost = (host: string) => {
    const known = addresses.get(host);
    if (known) return known;
    const lookup = publicWebhookHost(host);
    addresses.set(host, lookup);
    return lookup;
  };
  // Bound concurrent connections and isolate individual delivery outcomes.
  let failure: unknown;
  for (let start = 0; start < results.length; start += 3) {
    const settled = await Promise.allSettled(results.slice(start, start + 3).map(({id}) => deliver(db, id, sessionKey, checkHost)));
    failure ??= settled.find(result => result.status === 'rejected')?.reason;
  }
  if (failure) throw failure;
}
