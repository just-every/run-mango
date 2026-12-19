import { ProviderTransportError } from '@/core/shared/platform';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { recordRelayConfirmationRequest } from './relay-confirmations';

/** Settles a relay signup whose confirmation did not complete. A request the relay surely did not take (a refusal or a
 * deferral) can never be confirmed: Mango's confirmation ends at once on D1's seconds clock (the signup route's pending
 * check reads that clock), so it does not stand in for the visitor's next signup, and the address's daily allowance is
 * given back (the network and global counters stay spent). Any other failure (no answer, a lost answer, a relay 5xx after
 * the call, a D1 failure after its 202) may have mailed the visitor: the request stays pending with a read-back row, so
 * their click is still read, and it lapses with the relay's link. */
export async function settleRelaySignupFailure(db: D1Database, evidenceId: string, error: unknown, allowance: {key: string; reservedAt: number}) {
  if (!(error instanceof ProviderTransportError || error instanceof ProviderDeferredError))
    return recordRelayConfirmationRequest(db, undefined, evidenceId, new Date());
  await db.batch([
    db.prepare("UPDATE consent_confirmations SET expires_at=MIN(expires_at,CAST(strftime('%s','now') AS INTEGER)*1000),updated_at=? WHERE consent_evidence_id=? AND confirmed_at IS NULL").bind(Date.now(), evidenceId),
    db.prepare('UPDATE oa_limits SET count=MAX(0,count-1) WHERE key=? AND window=?').bind(allowance.key, Math.floor(allowance.reservedAt / 86_400_000)),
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
  if (['subscriber_confirm_busy', 'managed_mail_limited', 'subscriber_check_unavailable', 'relay_unreachable'].includes(code) || /^relay_status_(429|5\d\d)$/.test(code)) {
    const retryAfter = retryAfterSeconds ?? 600;
    return {status: 429 as const, retryAfter, body: {error: 'rate_limited', detail: `Too many signups right now. Try again in ${retryAfter} seconds.`}};
  }
  return undefined;
}
