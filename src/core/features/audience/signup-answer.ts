type Info = { sender: string; replyAddress?: string; turnstileAction?: 'subscribe' };

/** What every signup form says after a request. It is the same for a new, known, refused or lost address, and it never
 * advises a second signup: Mango does not repeat a confirmation the provider may already have. */
export function signupAnswer(info: Info, guide = false) {
  const wait = guide ? 'If we send a confirmation email, open it and press Confirm subscription to download your guide.'
    : info.turnstileAction === 'subscribe' ? 'If this address can get updates, a confirmation email arrives within a few minutes: press Confirm in it.'
      : 'If we send a confirmation email, press Confirm subscription in that email.';
  return `Request received. ${wait} If none arrives within an hour, check your spam folder, then write to ${info.sender}${info.replyAddress ? ` at ${info.replyAddress}` : ''}.`;
}
