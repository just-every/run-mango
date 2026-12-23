import { ProviderTransportError, type Platform } from '@/core/shared/platform';
import { recordActivity } from '@/core/features/auth/activity-record';
import { configuredFrom } from '@/core/features/sender-verification/identity';
import { unavailableInspection } from '@/core/features/sender-verification/service';
import { companyMailRelay } from '@/core/features/company-mail/connection';
import { createCompanyMailStore } from '@/core/features/company-mail/store';
import { outsideOffWords } from '@/core/features/company-mail/words';
import { VerificationError, relaySignedReason, type EvidenceStatus } from '@/core/features/sender-verification/types';
import { senderReasonText } from '@/core/features/sender-verification/reason-text';
import type { SenderStatus } from './types';
import { loadSenderSettings, saveSenderSettings } from './sender-persistence';
import { postalAddressWait, senderIdentitySchema, senderProfileSchema } from './sender-validation';
import { senderWriteAuthority } from './sender-authority';
import { sendingReadiness } from './readiness';

const safeStatus = (status: EvidenceStatus) => ({ state: status.state,
  reason: status.state === 'passed' && !['owner-confirmed', 'authentication-observed', relaySignedReason].includes(status.reason) ? 'Current evidence meets this check.' : senderReasonText(status.reason),
  observedAt: status.observedAt === undefined ? undefined : new Date(status.observedAt).toISOString(),
  expiresAt: status.expiresAt === undefined ? undefined : new Date(status.expiresAt).toISOString() });
/** A fixed code, never the provider's own text. */
export const senderCheckReason = (error: unknown) => error instanceof VerificationError ? error.reason
  : error instanceof ProviderTransportError ? 'provider-rejected' : 'verification-unavailable';
export function createSettingsService(platform: Pick<Platform, 'config' | 'mailer'> & Partial<Pick<Platform, 'database' | 'senderVerification' | 'sms' | 'ai' | 'commerce'>>) {
  return {
    /** The connections this installation actually composed, read live rather than from stored rows. */
    async providers() {
      const mail = await platform.mailer.capabilities(), at = new Date().toISOString();
      const providerName = mail.provider === 'sendgrid' ? 'SendGrid' : mail.provider === 'resend' ? 'Resend' : 'The mail provider';
      const configured = mail.configured && mail.canSendMarketing;
      const companyMail = companyMailRelay(platform.config);
      const outside = companyMail && platform.database ? (await createCompanyMailStore(platform.database).switchState())?.outside : undefined;
      const detail = companyMail
        ? `Run Edit Run sends sign-in, confirmations, newsletters and campaigns as your company’s own domain, from notifications@ that domain. ${outside === 'on' ? 'Mail to people outside your company is on.' : `People who confirmed through Run Edit Run can already get newsletters. ${outsideOffWords}`}`
        : platform.config.authMail
        ? `RER sends sign-in and subscription confirmations. ${configured ? `${providerName} sends newsletters through your own connection, with the sender checks above.` : 'Newsletters need your own SendGrid or Resend marketing connection in RER Configure.'}`
        : configured ? `${providerName} sends sign-in, confirmation and campaign email. Campaigns also need the sender checks above.` : mail.detail;
      const providers = [{ id: 'mail', adapter: 'mail.sender.v1', configured, status: configured ? 'available' : 'unavailable', updatedAt: at, detail }];
      if (platform.sms) providers.push({ id: 'sms', adapter: 'sms.sender.v1', configured: true, status: 'available', updatedAt: at, detail: (await platform.sms.capabilities()).detail });
      if (platform.ai) providers.push({ id: 'ai', adapter: 'ai.provider.v1', configured: true, status: 'available', updatedAt: at, detail: 'AI writing can draft campaign suggestions for your review.' });
      if (platform.commerce) providers.push({ id: 'commerce', adapter: 'commerce.store.v1', configured: true, status: 'available', updatedAt: at, detail: platform.commerce.capabilities().detail });
      const off = [platform.sms ? '' : 'text messages', platform.ai ? '' : 'AI writing', platform.commerce ? '' : 'a store connection'].filter(Boolean);
      return { providers, off };
    },
    /** Emails a one-time check from the configured sender to the operator's own address. */
    async sendOwnerConfirmation(operator: { id: string; email: string }) {
      // The email may already have left, so a log row that fails to save never changes the answer.
      const record = (action: string, detail = {}) => platform.database && recordActivity(platform.database.$client, { key: crypto.randomUUID(), action,
        entityType: 'sender-check', entityId: platform.config.mailSender.fromEmail, actorId: operator.id, detail })
        .catch(() => console.error('The sender check could not be written to the activity log'));
      try {
        if (!platform.senderVerification || !(await platform.mailer.capabilities()).configured) throw new VerificationError('verification-not-configured');
        if (platform.database) await loadSenderSettings({config: platform.config, database: platform.database});
        const sent = await platform.senderVerification.sendOwnerConfirmation(operator.email, platform.mailer);
        await record('sender-check.sent');
        return sent;
      } catch (error) {
        await record('sender-check.not-sent', { reason: senderCheckReason(error) });
        throw error;
      }
    },
    async saveSender(value: unknown, operatorId: string, request: Request) {
      if (!platform.database) throw new Error('Sender settings database is required.');
      const persistent = {config: platform.config, database: platform.database};
      return saveSenderSettings(persistent, value, await senderWriteAuthority(persistent, request, operatorId));
    },
    async senderStatus(): Promise<SenderStatus> {
      if (platform.database) await loadSenderSettings({config: platform.config, database: platform.database});
      const sender = platform.config.mailSender;
      const identity = { displayName: sender.displayName, fromEmail: sender.fromEmail,
        replyToEmail: sender.replyToEmail, physicalAddress: sender.physicalAddress };
      try {
        const capabilities = await platform.mailer.capabilities();
        if (!senderIdentitySchema.safeParse(identity).success) return {identity, readiness: sendingReadiness(undefined, identity.physicalAddress), validation: {state: capabilities.configured ? 'blocked' : 'unavailable', ready: false,
          detail: senderProfileSchema.safeParse(identity).success ? postalAddressWait : 'Save a valid business name, From email, reply-to email and physical postal address before sending.', checkedAt: new Date().toISOString()}};
        const inspection = capabilities.configured && platform.mailer.inspectSender
          ? await platform.mailer.inspectSender(configuredFrom(platform.config))
          : unavailableInspection('verification-not-configured');
        const ready = capabilities.configured && inspection.ready && Boolean(inspection.lease);
        return { identity, readiness: sendingReadiness(capabilities.configured ? inspection : undefined, identity.physicalAddress), validation: {
          state: !capabilities.configured ? 'unavailable' : ready ? 'ready' : inspection.provider.state === 'unknown' || (inspection.provider.state === 'passed' && inspection.dns.state === 'unknown') ? 'error' : 'blocked', ready,
          detail: !capabilities.configured ? 'Sending is off: no mail provider is configured for this copy of Mango.' : senderReasonText(inspection.reason),
          checkedAt: new Date(inspection.checkedAt).toISOString(),
        }, canSendCheck: capabilities.configured && inspection.reason !== relaySignedReason && Boolean(platform.senderVerification) && inspection.provider.state === 'passed' && inspection.dns.state === 'passed',
        evidence: { provider: safeStatus(inspection.provider), dns: safeStatus(inspection.dns), observation: safeStatus(inspection.observation) } };
      } catch {
        return { identity, readiness: sendingReadiness(undefined, identity.physicalAddress), validation: { state: 'error', ready: false,
          detail: 'The sender check failed. Check the mail provider configuration and try again.', checkedAt: new Date().toISOString() } };
      }
    },
  };
}
