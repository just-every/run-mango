import type { ProviderFact } from '@/core/shared/platform';

const day = 86_400_000;
// A request without an outcome by now lost its Worker (confirmation-resume.ts uses the same time).
const interrupted = 120_000;
const claimed = "EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=r.id||'_confirmation')";

/** Confirmation emails of public signups that did not go out, or may not have. Counts only, one per address by its latest signup.
 * - failed: the provider or relay refused it, reported it undelivered, or Mango stopped before sending it.
 * - outcome_unknown: it was handed over and the answer was lost. Never repeated, and never counted as sent or failed.
 * - waiting: nothing left Mango yet and the Cron still tries.
 * A later confirmation, provider event or relay answer moves an unknown one out of its count. */
export async function confirmationOutcomes(db: D1Database, now = Date.now()) {
  // A relay refusal ends the confirmation at once; an uncertain relay request keeps the relay link's three days.
  const row = await db.prepare(`SELECT
      COALESCE(SUM(status IN ('unsent','returned') OR (status='failed' AND (NOT handed OR ended))),0) failed,
      COALESCE(SUM((status='failed' AND handed AND NOT ended) OR (status='sending' AND handed AND created_at<?1)),0) unknown,
      COALESCE(SUM(status='deferred' OR (status='sending' AND NOT handed AND created_at<?1)),0) waiting
    FROM (SELECT r.status,r.created_at,${claimed} handed,COALESCE(c.expires_at<c.created_at+${day},0) ended
      FROM (SELECT id,status,MAX(created_at) created_at FROM audience_signup_requests WHERE status<>'duplicate' GROUP BY destination_hash) r
      JOIN consent_evidence e ON e.id=r.id AND e.channel='email' AND e.confirmation_required=1 AND e.confirmed_at IS NULL
      LEFT JOIN consent_confirmations c ON c.consent_evidence_id=r.id WHERE r.status<>'sent')`)
    .bind(now - interrupted).first<{ failed: number; unknown: number; waiting: number }>();
  return { failed: row!.failed, outcome_unknown: row!.unknown, waiting: row!.waiting };
}

/** Records what became of a confirmation, with one line in the contact's history. */
async function settle(db: D1Database, evidenceId: string, from: string[], to: 'sent' | 'returned' | 'unsent', detail: string, now: number, guard = '1') {
  const [changed] = await db.batch([
    db.prepare(`UPDATE audience_signup_requests AS r SET status=? WHERE id=? AND status IN (SELECT value FROM json_each(?)) AND ${claimed} AND ${guard}`)
      .bind(to, evidenceId, JSON.stringify(from)),
    db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
      SELECT id||?,contact_id,'confirmation-outcome',?,?,?,? FROM consent_confirmations WHERE consent_evidence_id=? AND changes()=1 ON CONFLICT(id) DO NOTHING`)
      .bind(`:${to}`, detail, now, now, now, evidenceId),
  ]);
  return changed.meta.changes > 0;
}

const prefix = 'consent-confirmation:';
const arrived = new Set<ProviderFact['kind']>(['accepted', 'delivered', 'complained', 'unsubscribed']);
const lost = new Set<ProviderFact['kind']>(['bounced', 'failed', 'suppressed']);

/** A verified provider event can settle a confirmation whose answer was lost, or report that one never arrived. */
export async function settleConfirmationFact(db: D1Database, fact: ProviderFact, now = Date.now()) {
  const reference = fact.detail.mangoReference;
  if (typeof reference !== 'string' || !reference.startsWith(prefix) || !(arrived.has(fact.kind) || lost.has(fact.kind))) return;
  // The mail carries the link's digest in base64url, the ledger in hex.
  const digest = reference.slice(prefix.length);
  if (!/^[A-Za-z0-9_-]{43}$/.test(digest)) return;
  const hex = [...atob(digest.replaceAll('-', '+').replaceAll('_', '/') + '=')].map(char => char.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  const row = await db.prepare("SELECT consent_evidence_id id FROM consent_confirmations WHERE token_digest=? AND channel='email' AND confirmed_at IS NULL")
    .bind(hex).first<{ id: string }>();
  if (!row) return;
  if (arrived.has(fact.kind)) await settle(db, row.id, ['failed', 'sending'], 'sent', 'The mail provider reported later that it took the confirmation.', now);
  else await settle(db, row.id, ['failed', 'sending', 'sent'], 'returned', 'The mail provider reported that the confirmation did not arrive. The reader can sign up again.', now);
}

/** The relay's own record settles a request whose answer was lost. `pending` counts only when no earlier request can explain it. */
export async function settleRelayState(db: D1Database, evidenceId: string, state: 'none' | 'pending', requestedAt: number, now: number) {
  if (state === 'pending') {
    await settle(db, evidenceId, ['failed'], 'sent', 'The relay reported later that it has the confirmation request.', now,
      `NOT EXISTS(SELECT 1 FROM audience_signup_requests o WHERE o.destination_hash=r.destination_hash AND o.id<>r.id AND o.status NOT IN ('unsent','duplicate') AND o.created_at<=r.created_at AND o.created_at>r.created_at-${4 * day})`);
    return;
  }
  // The call itself ends after 15 seconds. A relay link lives three days, so within a day "none" means it was never taken.
  if (now - requestedAt < 10 * 60_000 || now - requestedAt > day) return;
  if (await settle(db, evidenceId, ['failed'], 'unsent', 'The relay reported that it never took the confirmation request. The reader can sign up again.', now)) {
    await db.prepare('UPDATE consent_confirmations SET expires_at=MIN(expires_at,?),updated_at=? WHERE consent_evidence_id=? AND confirmed_at IS NULL')
      .bind(now, now, evidenceId).run();
  }
}
