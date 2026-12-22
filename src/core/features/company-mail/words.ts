/** Plain sentences for company mail, shared by the review page, the campaign report, Settings and the agent door. */
export const outsideSwitchPlace = 'Business > Settings > Domain, "Mail to customers and prospects"';
export const outsideOffWords = `Mail to people outside your company is off. The owner turns it on once in Run Edit Run: ${outsideSwitchPlace}. No agent can turn it on.`;

/** Codes under which a person stays queued, with the sentence a campaign shows while they wait. */
export const companyMailWaits = {
  'company-mail-off': `${outsideOffWords} Everyone still waiting stays queued.`,
  'company-mail-limit': 'Run Edit Run’s sending limit is reached. The rest stay queued and carry on when it opens again.',
  'company-mail-opt-outs': 'Mango is giving Run Edit Run your existing opt-out list. Sending starts when it has all of it.',
  'company-mail-domain': 'Your company domain is not set up to send yet. Your Business manager has the next step. Queued mail waits.',
  'company-mail-key': 'Run Edit Run refused this Mango’s mail key, or the Business is stopped. Resume the Business, or deploy fresh mail.sender settings. Queued mail waits.',
  'company-mail-reply': 'Run Edit Run does not accept your saved reply address, because it is not your company’s own. The owner saves it as the support email in Run Edit Run. Queued mail waits.',
  'company-mail-carried': 'Run Edit Run paused mail to the subscribers you moved in, because too many of them unsubscribed. They are still subscribed. Queued mail waits.',
  'company-mail-relay': 'Run Edit Run did not answer. Queued mail waits and is tried again.',
} as const;
export type CompanyMailWait = keyof typeof companyMailWaits;
export const companyMailWait = (code: string): string | undefined =>
  Object.hasOwn(companyMailWaits, code) ? companyMailWaits[code as CompanyMailWait] : undefined;
