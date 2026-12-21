import { ulid } from '@/core/shared/ids';
import { logRelayRefusal, relaySubscriberStatus, type RelaySubscriberConfig } from '@/core/platform/adapters/rer-subscribers';
import { relayPrefix, evidenceOffset } from './relay-evidence';

const relayLinkLifetimeMs = 3 * 24 * 3_600_000 + 3_600_000; // The relay's Confirm works 3 days; one hour of slack.
// Shares one scheduled invocation's subrequests (50 on Workers Free) with the lifecycle and report Cron consumers.
const statusCallsPerTick = 20;

// Keep the observed request bound to the confirmation's current owner, even
// if a merge committed during the network call. Cap duplicate admission at
// the relay link lifetime. No relay request supplies a Mango token to the user.
export async function recordRelayConfirmationRequest(db: D1Database, consentEvidenceId: string, now: Date) {
  const at = now.getTime(), id = `${relayPrefix}${ulid(at)}:${consentEvidenceId}`;
  const detail = 'Confirmation requested through the RER relay’s subscriber route; a relay list status cannot prove this signup.';
  const [, capped] = await db.batch<{expires_at: number}>([
    db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
      SELECT ?,contact_id,'confirmation-relay-requested',?,?,?,? FROM consent_confirmations WHERE consent_evidence_id=?`)
      .bind(id, detail, at, at, at, consentEvidenceId),
    db.prepare('UPDATE consent_confirmations SET expires_at=MIN(expires_at,?),updated_at=? WHERE consent_evidence_id=? AND confirmed_at IS NULL RETURNING expires_at')
      .bind(at + relayLinkLifetimeMs, at, consentEvidenceId),
  ]);
  const expires = capped.results[0]?.expires_at;
  return expires === undefined ? undefined : new Date(expires);
}

// Rotate bounded pages across destinations, including older completed relay
// requests. Link expiry ends a pending request, not an existing subscription.
export async function syncRelayWithdrawals(db: D1Database, relay: RelaySubscriberConfig,
  withdraw: (evidenceId: string, destination: string) => Promise<void>, now = new Date()) {
  const minute = Math.floor(now.getTime() / 60_000);
  const {results} = await db.prepare(`WITH requests AS (
    SELECT e.destination, max(h.id) AS latest
    FROM contact_history h JOIN consent_confirmations k ON k.consent_evidence_id=substr(h.id,${evidenceOffset + 1})
      AND k.contact_id=h.contact_id AND k.channel='email'
    JOIN consent_evidence e ON e.id=k.consent_evidence_id AND e.contact_id=k.contact_id AND e.channel='email'
    JOIN contact_email_addresses a ON a.email=e.destination AND a.contact_id=e.contact_id
    JOIN contacts c ON c.id=e.contact_id AND c.merge_lock IS NULL
    WHERE h.id>'relay-confirm:' AND h.id<'relay-confirm;' AND h.kind='confirmation-relay-requested'
      AND NOT EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending')
    GROUP BY e.destination
    -- Keep the latest receipt stable when a newer pending request expires
    -- alongside an older completed request for this same destination.
    HAVING max(k.confirmed_at IS NOT NULL OR k.expires_at>?)
  ), active AS (
    SELECT destination,substr(latest,${evidenceOffset + 1}) evidenceId FROM requests
    WHERE NOT EXISTS(SELECT 1 FROM contact_history WHERE id='relay-opt-out:'||substr(latest,${evidenceOffset + 1}))
  ) SELECT * FROM active ORDER BY destination LIMIT ${statusCallsPerTick}
    OFFSET (? % (SELECT 1 + max(0,count(*)-1)/${statusCallsPerTick} FROM active)) * ${statusCallsPerTick}`)
    .bind(now.getTime(), minute).all<{evidenceId: string; destination: string}>();
  for (const row of results) {
    const answer = await relaySubscriberStatus(relay, row.destination).catch(error => {
      logRelayRefusal('subscribers/status', {}, `transport ${error instanceof Error ? error.name : typeof error}; withdrawal check deferred`);
    });
    if (!answer) continue;
    if (answer.status !== 200 || !answer.state) {
      logRelayRefusal('subscribers/status', answer, 'Relay withdrawal check deferred.');
      if (answer.status === 429 || answer.status === 401 || answer.status === 403) break;
      continue;
    }
    if (answer.state === 'unsubscribed') await withdraw(row.evidenceId, row.destination);
  }
}
