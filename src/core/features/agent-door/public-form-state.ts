/** Whether the public form itself takes a sign-up now. `signup_pages` speaks of pages an agent publishes, so it can be
 * blocked while this form works. Settings decide it, as in the sign-up route, never a test sign-up. */
export function publicFormState(senderComplete: boolean, confirmations: 'blocked' | 'configured') {
  if (!senderComplete) return { state: 'closed' as const,
    says: 'The form at /subscribe tells visitors that the newsletter is not taking signups yet. Nothing is recorded.' }
  if (confirmations === 'blocked') return { state: 'takes_signups_without_confirmation' as const,
    says: 'The form at /subscribe answers a sign-up as usual, but the confirmation email cannot go out now. Where the company asks for a confirmation, nobody is subscribed without it. Do not share the form yet.' }
  return { state: 'open' as const, says: 'The form at /subscribe takes sign-ups. This holds also while signup_pages is blocked, which speaks only of pages an agent publishes.' }
}
