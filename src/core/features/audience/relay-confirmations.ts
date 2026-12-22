import { ulid } from '@/core/shared/ids';
import { settleRelayState } from './confirmation-outcomes';
import { logRelayRefusal, relaySubscriberStatus, type RelaySubscriberConfig } from '@/core/platform/adapters/rer-subscribers';

/** With a Business tool's relay key, a visitor confirms in RER's relay mail, on the relay's own page (platform business.md
 * "Mail to a tool's subscribers"). Mango records each confirmation it handed to the relay's subscriber route as one
 * contact_history row whose id leads with a ULID, so the minute Cron reads only recent requests through the primary-key
 * index, and reads each one's state back from the relay; `confirmed` confirms Mango's own record of that consent. */
const prefix = 'relay-confirm:';
const relayLinkLifetimeMs = 3 * 24 * 3_600_000 + 3_600_000; // The relay's Confirm works 3 days; one hour of slack.
// Shares one scheduled invocation's subrequests (50 on Workers Free) with the lifecycle and report Cron consumers.
const statusCallsPerTick = 20;

/** The read-back row, and Mango's confirmation capped at the relay link's lifetime: past it nothing can confirm the request,
 * so it must not stand in for the visitor's next signup. Without contactId the row takes the confirmation's own contact. */
export async function recordRelayConfirmationRequest(db: D1Database, contactId: string | undefined, consentEvidenceId: string, now: Date) {
  const at = now.getTime(), id = `${prefix}${ulid(at)}:${consentEvidenceId}`;
  const detail = 'Confirmation requested through the RER relay’s subscriber route; the relay mails its own Confirm link.';
  await db.batch([
    db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
      SELECT ?,${contactId === undefined ? 'contact_id' : '?'},'confirmation-relay-requested',?,?,?,? FROM consent_confirmations WHERE consent_evidence_id=?`)
      .bind(...(contactId === undefined ? [id] : [id, contactId]), detail, at, at, at, consentEvidenceId),
    db.prepare('UPDATE consent_confirmations SET expires_at=MIN(expires_at,?),updated_at=? WHERE consent_evidence_id=? AND confirmed_at IS NULL')
      .bind(at + relayLinkLifetimeMs, at, consentEvidenceId),
  ]);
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
  // ULIDs sort by time: the range below reads only requests from the relay link's lifetime ("relay-confirm;" ends the prefix).
  const { results } = await db.prepare(`SELECT k.consent_evidence_id AS evidenceId, e.destination, h.occurred_at AS requestedAt
    FROM contact_history h JOIN consent_confirmations k ON k.consent_evidence_id=substr(h.id,${prefix.length + 28})
    JOIN consent_evidence e ON e.id=k.consent_evidence_id
    WHERE h.id>? AND h.id<'relay-confirm;' AND k.confirmed_at IS NULL AND k.expires_at>? AND k.channel='email'
    ORDER BY h.id DESC`).bind(`${prefix}${ulid(at - relayLinkLifetimeMs).slice(0, 10)}`, at)
    .all<{ evidenceId: string; destination: string; requestedAt: number }>();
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
    else if (answer.state === 'none' || answer.state === 'pending') await settleRelayState(db, row.evidenceId, answer.state, row.requestedAt, at);
  }
  return { read: pending.length, confirmed };
}
