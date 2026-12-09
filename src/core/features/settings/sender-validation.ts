import { z } from 'zod';

export const senderDisplayName = z.string().refine(value => !/[\u0000-\u001f\u007f<>"\\{}]/u.test(value), 'Use plain text without control characters or markup.').trim().min(1).max(200);
export const senderEmail = z.string().refine(value => !/[\u0000-\u001f\u007f]/u.test(value), 'Email addresses cannot contain control characters.').trim().max(254).email('Enter a valid email address.');
export const senderPostalAddress = z.string().trim().min(5, 'Enter your complete physical postal address.').max(500)
  .refine(value => !/[\u0000-\u0009\u000b-\u001f\u007f<>{}]/u.test(value) && /\p{L}/u.test(value), 'Use a postal address without markup or control characters.');
export const senderIdentitySchema = z.object({
  displayName: senderDisplayName,
  fromEmail: senderEmail,
  replyToEmail: senderEmail,
  physicalAddress: senderPostalAddress,
}).strict();
export type SenderIdentity = z.infer<typeof senderIdentitySchema>;
/** What the owner may save before the postal address is known: everything but the address, which sending waits for. */
export const senderProfileSchema = senderIdentitySchema.extend({physicalAddress: senderPostalAddress.or(z.literal(''))});
export type SenderProfile = z.infer<typeof senderProfileSchema>;
/** The sentence every surface uses while the address is missing. */
export const postalAddressWait = 'Sending waits for your business postal address, which every newsletter prints in its footer. Add it in Settings → Sender identity. Drafts, previews and your list work without it.';

export function revisionMatchesSender(revision: {senderName: string; fromEmail: string; replyToEmail: string; physicalAddress: string}, identity: SenderIdentity) {
  return senderIdentitySchema.safeParse(identity).success && revision.senderName === identity.displayName
    && revision.fromEmail.toLowerCase() === identity.fromEmail.toLowerCase()
    && revision.replyToEmail.toLowerCase() === identity.replyToEmail.toLowerCase()
    && revision.physicalAddress === identity.physicalAddress;
}
