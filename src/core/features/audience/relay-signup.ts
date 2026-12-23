import { ProviderTransportError, type Platform } from '@/core/shared/platform';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { checkRelaySubscriber, logRelayRefusal, type RelayAnswer } from '@/core/platform/adapters/rer-subscribers';
import { recordRelayConfirmationRequest } from './relay-confirmations';
import type { SignupRefusalReason } from './signup-refusals';

/** What a visitor reads when their check did not pass. It follows from the relay's answer alone, never from Mango's list. */
export type VisitorRefusal = { status: 400 | 429 | 503; error: string; detail: string; retryAfter?: number;
  /** Counted for the owner. Without one the visitor's own input was refused. */
  reason?: SignupRefusalReason };

const signupPaused:VisitorRefusal = { status: 503, error: 'signup_unavailable', detail: 'Signup is not working for the moment. Nothing was saved. Please try again later.', retryAfter: 600, reason: 'mail-service-unavailable' };
const closed: VisitorRefusal = { status: 503, error: 'signup_unavailable', detail: 'Signup is not available right now. Nothing was saved.', reason: 'mail-service-unavailable' };

function wait(seconds: number) {
  if (seconds <= 90) return 'in a minute';
  if (seconds < 5400) return `in ${Math.ceil(seconds / 60)} minutes`;
  return `in ${Math.ceil(seconds / 3600)} hours`;
}

function visitorRefusal(answer: Partial<RelayAnswer>): VisitorRefusal {
  const { status, code } = answer;
  if (status === 403 && code === 'subscriber_check_failed') return { status: 400, error: 'verification_failed', detail: 'Complete the verification and try again.' };
  if (status === 400 && code === 'subscriber_email_invalid') return { status: 400, error: 'invalid_signup', detail: 'Use your plain email address, without a +tag or other alias.' };
  if (status === 429) {
    const retryAfter = answer.retryAfterSeconds ?? (code === 'subscriber_confirm_busy' ? 3600 : 60);
    return { status: 429, error: 'rate_limited', detail: `Too many signups right now. Please try again ${wait(retryAfter)}.`, retryAfter, reason: 'mail-service-busy' };
  }
  // The key, the domain or the sender name needs the owner first.
  if (status === 401 || status === 403 || status === 409 || code === 'managed_mail_sender_invalid') return closed;
  return { ...signupPaused, retryAfter: answer.retryAfterSeconds ?? signupPaused.retryAfter };
}

const causes: Partial<Record<string, string>> = {
  subscriber_check_failed: 'The relay refused the visitor\'s Turnstile token (missing, used or not from its subscribe widget).',
  subscriber_email_invalid: 'The relay takes only a plain address.',
  subscriber_check_unavailable: 'Turnstile did not answer the relay, so no visitor could be checked.',
  managed_mail_limited: 'More signups in a minute than the relay takes from one tool.',
  subscriber_confirm_busy: 'The relay\'s signups for this day are used up.',
  business_mail_subscribers_domain_unproved: 'The relay mails visitors only after the owner proves the Business\'s domain by DNS or Cloudflare (Business page).',
  managed_mail_sender_invalid: 'The relay cannot use the Business\'s name as a sender.',
};
function ownerCause(answer: Partial<RelayAnswer>) {
  if (answer.status === 401) return 'The relay refused MAIL_API_KEY as invalid or revoked; ask mail.sender again and redeploy with its answer.';
  if (answer.status === 404) return 'The relay does not offer the visitor check yet, so signups wait until it does.';
  return causes[answer.code ?? ''] ?? 'The relay did not pass the visitor\'s check.';
}

/** Has RER's relay check this visitor, before Mango reads its list or anything that depends on it. A refusal is the same
 * for everybody, and only a pass lets the signup go on: a relay without this call takes no signups. */
export async function checkRelayVisitor(platform: Platform, email: string, visitor: { turnstileToken: string; remoteIp?: string }): Promise<{ pass: string; refused?: undefined } | { refused: VisitorRefusal }> {
  const relay = platform.config.authMail!, { displayName, fromEmail } = platform.config.mailSender;
  // While Mango's own sending is held nobody could be mailed, so nobody spends a check.
  if (await (platform.confirmationMailer ?? platform.mailer).paused?.(`${displayName} <${fromEmail}>`)) return { refused: signupPaused };
  let answer: Partial<RelayAnswer>, why: string | undefined;
  try { answer = await checkRelaySubscriber({ apiKey: relay.apiKey, relayUrl: relay.relayUrl }, email, visitor); }
  catch (error) { answer = {}; why = `The relay did not answer (transport ${error instanceof Error ? error.name : typeof error}).`; }
  if (answer.pass) return { pass: answer.pass };
  logRelayRefusal('subscribers/check', answer, why ?? ownerCause(answer));
  return { refused: visitorRefusal(answer) };
}

/** Settles a relay signup whose confirmation did not complete. A request the relay surely did not take (a refusal or a
 * deferral) can never be confirmed: Mango's confirmation ends at once on D1's seconds clock (the signup route's pending
 * check reads that clock), so it does not stand in for the visitor's next signup, and the address's daily allowance is
 * given back (the network and global counters stay spent). Any other failure (no answer, a lost answer, a relay 5xx after
 * the call, a D1 failure after its 202) may have mailed the visitor: the request stays pending with a read-back row, so
 * their click is still read, and it lapses with the relay's link. The visitor already has the answer everybody gets, so
 * this returns the words for the contact's history. */
export async function settleRelaySignupFailure(db: D1Database, evidenceId: string, error: unknown, allowance: {key: string; reservedAt: number}) {
  await db.prepare("UPDATE audience_signup_requests SET status='failed' WHERE id=?").bind(evidenceId).run();
  if (!(error instanceof ProviderTransportError || error instanceof ProviderDeferredError)) {
    await recordRelayConfirmationRequest(db, undefined, evidenceId, new Date());
    return 'The relay\u2019s answer to the confirmation request was lost; Mango reads the outcome back from the relay for 3 days.';
  }
  await db.batch([
    db.prepare("UPDATE consent_confirmations SET expires_at=MIN(expires_at,CAST(strftime('%s','now') AS INTEGER)*1000),updated_at=? WHERE consent_evidence_id=? AND confirmed_at IS NULL").bind(Date.now(), evidenceId),
    db.prepare('UPDATE oa_limits SET count=MAX(0,count-1) WHERE key=? AND window=?').bind(allowance.key, Math.floor(allowance.reservedAt / 86_400_000)),
  ]);
  return error instanceof ProviderDeferredError ? 'No confirmation was sent: sending is paused. The reader can sign up again.'
    : `No confirmation was sent. ${error.failure.detail} The reader can sign up again.`;
}
