import { ProviderTransportError } from '@/core/shared/platform';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';

/** A request RER's relay did not take (a refusal, a deferral or an unanswered call) can never be confirmed: the relay mails
 * nothing Mango can read back, and the visitor's token is spent. Ending Mango's confirmation at once keeps it from counting
 * as a pending request that would silently swallow the visitor's next signup. When the relay surely sent nothing, the
 * address's daily confirmation allowance is given back; the network and global counters stay spent. */
export async function endRelayRefusedConfirmation(db: D1Database, evidenceId: string, error: unknown, allowance: {key: string; reservedAt: number}) {
  const now = Date.now(), nothingSent = error instanceof ProviderTransportError || error instanceof ProviderDeferredError;
  await db.batch([
    // The signup route's pending check reads D1's seconds clock, so the end is written on that clock.
    db.prepare("UPDATE consent_confirmations SET expires_at=MIN(expires_at,CAST(strftime('%s','now') AS INTEGER)*1000),updated_at=? WHERE consent_evidence_id=? AND confirmed_at IS NULL").bind(now, evidenceId),
    ...(nothingSent ? [db.prepare('UPDATE oa_limits SET count=MAX(0,count-1) WHERE key=? AND window=?').bind(allowance.key, Math.floor(allowance.reservedAt / 86_400_000))] : []),
  ]);
}

/** The answers a visitor can act on: Mango's own deferral, or the relay's (platform business.md) failed check, alias spelling
 * or sign-up limits. */
export function relayVisitorAnswer(error: unknown) {
  // Mango's own pacing or a hold deferred the request; the relay never saw it, so the visitor may simply try again then.
  if (error instanceof ProviderDeferredError) return {status: 429 as const, retryAfter: Math.max(1, Math.ceil((error.retryAt.getTime() - Date.now()) / 1000)),
    body: {error: 'rate_limited', detail: 'Too many signups right now. Please try again in a minute.'}};
  if (!(error instanceof ProviderTransportError)) return undefined;
  const {code, retryAfterSeconds} = error.failure;
  if (code === 'subscriber_check_failed') return {status: 400 as const, body: {error: 'verification_failed', detail: 'Complete the verification and try again.'}};
  if (code === 'subscriber_email_invalid') return {status: 400 as const, body: {error: 'invalid_signup', detail: 'Use your plain email address, without a +tag or other alias.'}};
  if (['subscriber_confirm_busy', 'managed_mail_limited', 'subscriber_check_unavailable'].includes(code) || /^relay_status_(429|5\d\d)$/.test(code))
    return {status: 429 as const, retryAfter: retryAfterSeconds ?? 600, body: {error: 'rate_limited', detail: 'Too many signups right now. Please try again later.'}};
  return undefined;
}
