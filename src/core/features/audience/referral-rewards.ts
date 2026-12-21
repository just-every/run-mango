import { withoutRelayRequest } from './relay-evidence';
import { loadSenderSettings } from '@/core/features/settings/sender-persistence';
import { senderIdentitySchema } from '@/core/features/settings/sender-validation';
import { ProviderDeferredError } from '@/core/shared/provider-deferred-error';
import { ProviderTransportError, type Platform } from '@/core/shared/platform';
import { sha256 } from '@/core/shared/ids';

export const referralRewardFileKey = (milestoneId: string) => `referral-rewards/${milestoneId}`;
export const referralRewardFilePurpose = 'referral-reward-file';

const activeEmail = `a.contact_id = c.id AND a.channel_status = 'subscribed'
  AND c.email_status = 'subscribed' AND c.merge_lock IS NULL
  AND EXISTS (SELECT 1 FROM consent_evidence e WHERE e.contact_id = c.id AND e.destination = a.email
    AND e.channel = 'email' AND e.confirmed_at IS NOT NULL AND ${withoutRelayRequest()})`;
const retryWindowMs = 60 * 60_000;

type Award = {
  id: string;
  milestoneId: string;
  awardedAt: number;
  attemptedAt: number | null;
  title: string;
  kind: 'code' | 'file' | 'manual';
  reward: string;
  email: string | null;
};

export function createReferralRewards(platform: Platform) {
  const db = platform.database.$client;

  async function link(contactId: string, requestUrl?: URL) {
    const code = `r_${crypto.randomUUID().replaceAll('-', '')}`;
    const row = await db.prepare(`INSERT INTO subscriber_referral_links (contact_id, code, created_at)
      SELECT c.id, ?, ? FROM contacts c WHERE c.id = ?
        AND EXISTS (SELECT 1 FROM contact_email_addresses a WHERE ${activeEmail})
      ON CONFLICT(contact_id) DO UPDATE SET code = subscriber_referral_links.code RETURNING code`)
      .bind(code, Date.now(), contactId).first<{code: string}>();
    if (!row) return undefined;
    const url = new URL('/subscribe', platform.config.local && requestUrl ? requestUrl : platform.config.publicBaseUrl);
    url.searchParams.set('ref', row.code);
    return url.href;
  }

  async function settle(award: Award, state: 'sent' | 'failed' | 'uncertain' | 'withheld', from: 'queued' | 'sending') {
    const now = Date.now();
    await db.prepare(`UPDATE subscriber_referral_awards
      SET state = ?, fulfilled_at = CASE WHEN ? = 'sent' AND ? <> 'manual' THEN ? ELSE fulfilled_at END
      WHERE id = ? AND state = ? AND available_at <= ?
        AND NOT EXISTS (SELECT 1 FROM audience_erasures WHERE state = 'pending')`).bind(state, state, award.kind, now, award.id, from, now).run();
  }

  async function retry(award: Award, availableAt: number) {
    if (availableAt >= award.awardedAt + retryWindowMs) return settle(award, 'failed', 'sending');
    await db.prepare("UPDATE subscriber_referral_awards SET state = 'queued', available_at = ? WHERE id = ? AND state = 'sending'")
      .bind(availableAt, award.id).run();
  }

  async function deliver(award: Award) {
    if (!award.email || platform.config.local) return settle(award, 'withheld', 'queued');
    if (award.attemptedAt !== null && Date.now() >= award.awardedAt + retryWindowMs) return settle(award, 'failed', 'queued');
    const sender = senderIdentitySchema.safeParse(await loadSenderSettings(platform));
    const capabilities = await platform.mailer.capabilities();
    // Managed service mail is authorized for sign-in and confirmation only.
    if (!sender.success || !capabilities.configured || !['sendgrid', 'resend'].includes(capabilities.provider ?? '')) {
      return settle(award, 'failed', 'queued');
    }
    let details: string;
    if (award.kind === 'file') {
      // An erasure can remove the original object while retaining the milestone record.
      if (!await platform.blobs.head(referralRewardFileKey(award.milestoneId))) return settle(award, 'failed', 'queued');
      const token = await platform.publicTokens.issue({
        id: award.id, purpose: referralRewardFilePurpose, expiresAt: new Date(Date.now() + 30 * 86400_000),
      });
      const url = new URL(`/consent/referral-reward/${token}`, platform.config.publicBaseUrl);
      details = `Download your reward within 30 days: ${url.href}`;
    } else {
      details = award.kind === 'code' ? `Your reward code: ${award.reward}` : award.reward;
    }
    const identity = sender.data;
    const idempotencyKey = `referral-reward:${award.id}`;
    const destinationHash = await sha256(`${platform.config.contactHashSalt}:${award.email}`);
    const now = Date.now();
    const claimed = await db.prepare(`UPDATE subscriber_referral_awards SET state = 'sending', attempted_at = ?
      WHERE id = ? AND state = 'queued' AND available_at <= ?
        AND NOT EXISTS (SELECT 1 FROM audience_erasures WHERE state = 'pending')
        AND EXISTS (SELECT 1 FROM contacts c JOIN contact_email_addresses a ON ${activeEmail}
          WHERE c.id = subscriber_referral_awards.referrer_id AND a.email = ?)
        AND NOT EXISTS (SELECT 1 FROM contact_suppressions WHERE destination_hash = ? AND channel = 'email')
        AND NOT EXISTS (SELECT 1 FROM surviving_opt_outs WHERE destination_hash = ? AND channel = 'email'
          AND occurred_at >= (SELECT MAX(confirmed_at) FROM consent_evidence
            WHERE contact_id = subscriber_referral_awards.referrer_id AND destination = ? AND channel = 'email'))
      RETURNING id`).bind(now, award.id, now, award.email, destinationHash, destinationHash, award.email).first();
    if (!claimed) return settle(award, 'withheld', 'queued');

    let handoff;
    try {
      handoff = await platform.mailer.send({
        purpose: 'referral-reward',
        recipientStepId: idempotencyKey,
        idempotencyKey,
        handoffStartedAt: new Date(now),
        to: award.email,
        sender: `${identity.displayName} <${identity.fromEmail}>`,
        content: { subject: 'You earned a referral reward', text: `${award.title}\n\n${details}\n\n${identity.displayName}\n${identity.physicalAddress}`, replyTo: identity.replyToEmail },
        callbackUrl: new URL('/webhooks/mail/resend', platform.config.publicBaseUrl).href,
      });
    } catch (error) {
      if (error instanceof ProviderDeferredError) {
        return retry(award, error.retryAt.getTime());
      }
      if (error instanceof ProviderTransportError && !error.failure.permanent) {
        const retryAfter = error.failure.retryAfterSeconds ?? 0;
        const delay = Number.isFinite(retryAfter) ? Math.max(60, retryAfter) : 60;
        return retry(award, Date.now() + delay * 1_000);
      }
      return settle(award, error instanceof ProviderTransportError ? 'failed' : 'uncertain', 'sending');
    }
    await settle(award, handoff.disposition === 'accepted' ? 'sent' : 'uncertain', 'sending');
  }

  async function deliverQueued(evidenceId?: string) {
    const now = Date.now();
    if (!evidenceId) {
      // A stopped process may have started handoff. Never send an uncertain award twice.
      await db.prepare("UPDATE subscriber_referral_awards SET state = 'uncertain' WHERE state = 'sending' AND attempted_at < ?")
        .bind(now - 15 * 60_000).run();
    }
    const rows = await db.prepare(`SELECT w.id, w.awarded_at AS awardedAt, w.attempted_at AS attemptedAt,
      m.id AS milestoneId, m.title, m.kind, m.reward,
      (SELECT a.email FROM contacts c JOIN contact_email_addresses a ON ${activeEmail}
        WHERE c.id = w.referrer_id ORDER BY a.email = c.email DESC, a.email LIMIT 1) AS email
      FROM subscriber_referral_awards w JOIN subscriber_referral_milestones m ON m.id = w.milestone_id
      WHERE w.state = 'queued' AND w.available_at <= ?
        AND (? IS NULL OR w.referrer_id = (SELECT referrer_id FROM subscriber_referrals
          WHERE evidence_id = ? AND confirmed_at IS NOT NULL))
      ORDER BY w.awarded_at, w.id LIMIT 25`).bind(now, evidenceId ?? null, evidenceId ?? null).all<Award>();
    for (const award of rows.results) await deliver(award);
  }

  return {link, deliverQueued, deliverForConfirmation: (evidenceId: string) => deliverQueued(evidenceId)};
}
