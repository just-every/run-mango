type TextConsent = {channel: string; destination: string; captureMethod: string; confirmedAt: Date | null; createdAt: Date};

/** The public text form asks for a number, never for a name. When it joins a contact that was already there, whoever
 * holds the number now need not be the person on record, so texts to it use the author's fallbacks. A contact that
 * began with that form, or whose newest text consent came from the owner, keeps its recorded details. */
export function joinedByTextOnly(contact: {createdAt: Date}, evidence: TextConsent[], destination: string) {
  const texts = evidence.filter(entry => entry.channel === 'sms' && entry.destination === destination);
  const newest = texts.filter(entry => entry.confirmedAt)
    .reduce<TextConsent | undefined>((last, entry) => last && last.confirmedAt! >= entry.confirmedAt! ? last : entry, undefined);
  // Someone who asked twice began with the first request, confirmed or not.
  return newest?.captureMethod === 'hosted-sms-signup'
    && texts.every(entry => entry.captureMethod !== 'hosted-sms-signup' || contact.createdAt < entry.createdAt);
}

/** Capture, imports and store sync historically use a destination as the contact's
 * display label when no name was supplied. That label is useful in contact lists,
 * but it is not a recorded name and must not displace an authored fallback. */
export function contactPersonalisation(contact: {displayName: string; email?: string | null}, destination: string) {
  const name = contact.displayName.trim();
  const identities = [contact.email, destination].filter((value): value is string => Boolean(value));
  return {displayName: name && !identities.some(identity => identity.toLowerCase() === name.toLowerCase()) ? name : undefined};
}
