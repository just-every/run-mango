import type { Platform } from '@/core/shared/platform';
import { ProviderTransportError } from '@/core/shared/platform';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { withErasureWriteFence } from './erasure/write-fence';
import { pendingErasure } from './erasure/maintenance';
import { recordConfirmationDeferral } from './confirmation-deferred';
import { countSignupRefusal } from './signup-refusals';
import { countUnfinishedSignups, endUncapturedSignups, hasUncapturedSignups, unfinishedSignups } from './signup-admission';
import { recordRelayConfirmationRequest } from './relay-confirmations';
import { relaySubscribeSiteKey } from './signup-security';
import type { createAudienceService } from './service';

// A confirmation sent much later than the sign-up would surprise the reader.
const waitLimitMs = 86_400_000;
// An open confirmation stands in for the reader's next sign-up this long, so an unsent one must be ended until then.
const standsMs = 30 * 86_400_000;
// A capture that recorded no outcome by now lost its Worker before any handoff.
const interruptedMs = 120_000;
// One Cron tick. Later rows wait for the next one.
const tickMs = 45_000, rowsPerTick = 20;

export const unsentAfterChange = 'The confirmation was not sent because the address, its permission or the form changed after the sign-up.';

const claimed = "EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=audience_signup_requests.id||'_confirmation')";

/** What became of a sign-up whose confirmation did not complete. The public answer is the same for all of them.
 * - waiting: no email left Mango. The Cron below sends it.
 * - unsent: no email left Mango and none will. The reader may sign up again after an hour.
 * - uncertain: the provider may have it. It is never repeated.
 * - known: the provider's own event already said what became of it. */
export async function settleSignupFailure(db: D1Database, evidenceId: string, error: unknown) {
  const refused = error instanceof ProviderTransportError && error.failure.permanent;
  // The provider certainly did not take it and may take it later.
  if (error instanceof ProviderTransportError && !refused)
    await recordConfirmationDeferral(db, evidenceId, new Date(Date.now() + Math.max(60, error.failure.retryAfterSeconds ?? 0) * 1000));
  const row = await db.prepare(`UPDATE audience_signup_requests SET status=coalesce(?,CASE WHEN status IN ('sent','returned') THEN status WHEN ${claimed} THEN 'failed'
      WHEN EXISTS(SELECT 1 FROM consent_evidence e WHERE e.id=audience_signup_requests.id AND e.confirmation_required=1) THEN 'deferred'
      ELSE 'unsent' END) WHERE id=? RETURNING status`).bind(refused ? 'unsent' : null, evidenceId).first<{ status: string }>();
  return row?.status === 'deferred' ? 'waiting' : row?.status === 'failed' ? 'uncertain' : row?.status === 'unsent' ? 'unsent' : 'known';
}

type Audience = Pick<ReturnType<typeof createAudienceService>, 'resumeSignupConfirmation' | 'recordPublicSignupRefusal' | 'addressChanges'>;
type Waiting = { id: string; email: string; method: string; created: number };

/** A visitor has the answer before Mango settles the sign-up. Where the Worker stopped in between, this leaves the owner the
 * trace the lost work could not: a counted sign-up that recorded nothing, or a relay request whose answer nobody read. The
 * relay may have mailed that one, so it is never repeated and never called sent; the read-back below settles it. */
async function traceInterruptedSignups(platform: Platform, audience: () => Promise<Audience>, now: number) {
  const db = platform.database.$client, before = now - interruptedMs;
  const lost = relaySubscribeSiteKey(platform) ? (await db.prepare(`SELECT e.id,e.destination email,e.capture_method method,r.created_at created,
      EXISTS(SELECT 1 FROM contact_history a WHERE a.contact_id=e.contact_id AND a.kind='confirmation-relay-requested' AND a.id GLOB '*:'||e.id) answered
    FROM audience_signup_requests r JOIN consent_evidence e ON e.id=r.id
    WHERE r.status='sending' AND r.created_at<? AND e.channel='email' AND e.confirmation_required=1 AND e.confirmed_at IS NULL
      AND EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=e.id||'_confirmation') LIMIT ?`).bind(before, rowsPerTick).all<Waiting & { answered: number }>()).results : [];
  if (!lost.length && !await unfinishedSignups(db, now) && !await hasUncapturedSignups(db, now) || await pendingErasure(db)) return;
  await withErasureWriteFence(db, async () => {
    await countUnfinishedSignups(db, now);
    await endUncapturedSignups(db, now);
    const service = lost.length ? await audience() : undefined;
    for (const row of lost) {
      // The read-back row is written once the relay took the request, or by the settling that marks it failed first.
      if (row.answered) { await db.prepare("UPDATE audience_signup_requests SET status='sent' WHERE id=? AND status='sending'").bind(row.id).run(); continue; }
      await recordRelayConfirmationRequest(db, undefined, row.id, new Date(row.created));
      await db.prepare("UPDATE audience_signup_requests SET status='failed' WHERE id=? AND status='sending'").bind(row.id).run();
      await countSignupRefusal(db, row.method === 'kiosk' ? 'kiosk' : 'hosted', 'delivery-failed');
      await service!.recordPublicSignupRefusal(row.email, 'Mango stopped before it read the relay\u2019s answer to the confirmation request; it reads the outcome back from the relay for 3 days.');
    }
  });
}

/** Sends the confirmations of sign-ups that met the sending pace, a provider hold or a restart. Every attempt
 * passes the same checks and once-only claim as the first one. With RER's relay they end unsent instead. */
export async function resumeSignupConfirmations(platform: Platform, audience: () => Promise<Audience>) {
  const db = platform.database.$client, started = Date.now();
  if (await db.prepare("SELECT 1 FROM reader_address_changes WHERE state='confirm' LIMIT 1").first() && !await pendingErasure(db)) {
    await withErasureWriteFence(db, async () => (await audience()).addressChanges.maintain());
  }
  await traceInterruptedSignups(platform, audience, started);
  const rows = (await db.prepare(`SELECT e.id,e.destination email,e.capture_method method,r.created_at created
    FROM consent_evidence e JOIN audience_signup_requests r ON r.id=e.id
    LEFT JOIN contact_history d ON d.id=e.id||'_confirmation:deferred'
    WHERE e.channel='email' AND e.occurred_at>? AND e.confirmation_required=1 AND e.confirmed_at IS NULL
      AND (r.status='deferred' OR (r.status='sending' AND r.created_at<?))
      AND NOT EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=e.id||'_confirmation')
    ORDER BY coalesce(d.updated_at,r.created_at) LIMIT ?`).bind(started - standsMs, started - interruptedMs, rowsPerTick).all<Waiting>()).results;
  if (!rows.length) return;
  const service = await audience(), failures: unknown[] = [];

  async function abandon(row: Waiting, reason: string) {
    // A merge in progress holds the contact. The next tick looks again.
    const settled = await db.prepare(`UPDATE audience_signup_requests SET status='unsent' WHERE id=? AND NOT ${claimed} AND NOT EXISTS(
      SELECT 1 FROM consent_evidence e JOIN contacts c ON c.id=e.contact_id WHERE e.id=audience_signup_requests.id AND c.merge_lock IS NOT NULL)`)
      .bind(row.id).run();
    if (settled.meta.changes) await service.recordPublicSignupRefusal(row.email, reason);
    return settled.meta.changes > 0;
  }
  const count = (row: Waiting) => countSignupRefusal(db, row.method === 'kiosk' ? 'kiosk' : 'hosted', 'delivery-failed');
  /** The time to try again when Mango held the email back, otherwise nothing. */
  async function attempt(row: Waiting) {
    try {
      const sent = await service.resumeSignupConfirmation(row.id, platform.agentInstallation);
      if (sent) await db.prepare("UPDATE audience_signup_requests SET status='sent' WHERE id=? AND status<>'returned'").bind(row.id).run();
      else await abandon(row, unsentAfterChange);
    } catch (error) {
      const outcome = await settleSignupFailure(db, row.id, error);
      if (outcome !== 'waiting' && outcome !== 'known') {
        await count(row);
        await service.recordPublicSignupRefusal(row.email, outcome === 'unsent' ? 'The mail provider refused the confirmation. The reader can sign up again.'
          : 'Confirmation delivery could not be established; no automatic retry.');
      }
      if (error instanceof ProviderDeferredError) return error;
      if (!(error instanceof ProviderTransportError)) failures.push(error);
    }
  }

  // RER's relay mails only a reader whose own check on the form it has just verified, so nothing waiting can go through it.
  const ended = relaySubscribeSiteKey(platform) ? 'The confirmation was never sent, and Run Edit Run mails only a reader who has just passed the check on the form. The reader can sign up again.' : undefined;
  for (const row of rows) {
    if (ended || started - row.created > waitLimitMs) {
      if (await pendingErasure(db)) return;
      await withErasureWriteFence(db, async () => {
        if (await abandon(row, ended ?? 'The confirmation could not be sent within a day of the sign-up. The reader can sign up again.')) await count(row);
      });
      continue;
    }
    for (;;) {
      if (await pendingErasure(db)) return;
      const held = await withErasureWriteFence(db, () => attempt(row));
      if (!held) break;
      const wait = held.retryAt.getTime() - Date.now();
      // A hold or an outage stops every email. Only the gap between two mails is worth waiting for.
      if (held.code !== 'provider-pacing' || Date.now() + wait - started > tickMs) return;
      await new Promise(resolve => setTimeout(resolve, Math.max(1, wait)));
    }
  }
  if (failures.length) throw failures[0];
}
