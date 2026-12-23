// @ts-expect-error Base mail ships runtime-validated portable ESM.
import { MailValidationError } from '@/vendor/base/mail/index.mjs';
import { ProviderTransportError } from '@/core/shared/platform';

/** The mail library refuses input it cannot send before any request leaves. That is a final
 * answer about this one message, never an uncertain handoff or trouble at the provider. Once
 * a request left, the same error says nothing about whether the provider took the message. */
export const refusedInput = (asked: () => boolean) => (error: unknown): never => {
  if (error instanceof MailValidationError && !asked()) throw new ProviderTransportError({ outcome: 'known-not-accepted', permanent: true,
    code: (error as { code: string }).code, detail: 'This message could not be built, so nothing was sent to the mail provider.' });
  throw error;
};
