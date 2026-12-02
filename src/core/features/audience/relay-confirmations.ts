import { logRelayRefusal, relaySubscriberStatus, type RelaySubscriberConfig } from '@/core/platform/adapters/rer-subscribers';

/** With a Business tool's relay key, a visitor confirms in RER's relay mail, on the relay's own page (platform business.md
 * "Mail to a tool's subscribers"). Mango records which confirmations it handed to the relay's subscriber route and reads
 * each one's state back from the relay on the minute Cron; `confirmed` confirms Mango's own record of that consent. */
const kind = 'confirmation-relay-requested';
const relayLinkLifetimeMs = 3 * 24 * 3_600_000 + 3_600_000; // The relay's Confirm works 3 days; one hour of slack.
const statusCallsPerTick = 40;

export async function recordRelayConfirmationRequest(db: D1Database, contactId: string, consentEvidenceId: string, now: Date) {
  const at = now.getTime();
  await db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING`)
    .bind(`${consentEvidenceId}_relay_subscriber`, contactId, kind,
      'Confirmation requested through the RER relay’s subscriber route; the relay mails its own Confirm link.', at, at, at).run();
}

/** Newer requests are read every minute, then every 5 minutes, then every 30, spread by id so ticks stay even. */
function due(id: string, ageMs: number, minute: number) {
  const period = ageMs < 15 * 60_000 ? 1 : ageMs < 2 * 3_600_000 ? 5 : 30;
  let spread = 0;
  for (const char of id) spread = (spread * 31 + char.charCodeAt(0)) % 1_000_003;
  return (minute + spread) % period === 0;
}

export async function syncRelayConfirmations(db: D1Database, relay: RelaySubscriberConfig,
  confirm: (consentEvidenceId: string, now: Date) => Promise<{ kind: string }>, now = new Date()) {
  const at = now.getTime(), minute = Math.floor(at / 60_000);
  const { results } = await db.prepare(`SELECT k.consent_evidence_id AS evidenceId, e.destination, h.occurred_at AS requestedAt
    FROM contact_history h JOIN consent_confirmations k ON h.id=k.consent_evidence_id||'_relay_subscriber'
    JOIN consent_evidence e ON e.id=k.consent_evidence_id
    WHERE h.kind=? AND h.occurred_at>? AND k.confirmed_at IS NULL AND k.expires_at>? AND k.channel='email'
    ORDER BY h.occurred_at DESC LIMIT 400`).bind(kind, at - relayLinkLifetimeMs, at).all<{ evidenceId: string; destination: string; requestedAt: number }>();
  const pending = results.filter(row => due(row.evidenceId, at - row.requestedAt, minute)).slice(0, statusCallsPerTick);
  let confirmed = 0;
  for (const row of pending) {
    const answer = await relaySubscriberStatus(relay, row.destination).catch(error => {
      logRelayRefusal('subscribers/status', {}, `transport ${error instanceof Error ? error.name : typeof error}; relay confirmations are read again next tick`);
      return undefined;
    });
    if (!answer) return { read: pending.length, confirmed };
    if (answer.status !== 200 || !answer.state) {
      logRelayRefusal('subscribers/status', answer, 'The relay did not answer a confirmation read-back; relay confirmations are read again next tick.');
      return { read: pending.length, confirmed };
    }
    if (answer.state === 'confirmed' && (await confirm(row.evidenceId, now)).kind === 'confirmed') confirmed++;
  }
  return { read: pending.length, confirmed };
}
