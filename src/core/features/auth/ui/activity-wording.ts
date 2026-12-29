/** What a log row says in people's words. The stored action names stay as they are for filters and the CSV. */
const known: Record<string, string> = {
  'integration.settings.credentials.post': 'Created an integration credential',
  'integration.settings.credentials.delete': 'Revoked an integration credential',
  'integration.api.contacts.get': 'Read contacts',
  'integration.api.contacts.put': 'Added or updated a contact',
  'integration.api.segments.get': 'Read segments',
  'integration.api.events.get': 'Read events',
  'integration.api.events.post': 'Recorded an event',
  'integration.api.suppressions.post': 'Recorded an opt-out',
  'integration.api.campaigns.send.post': 'Sent a campaign',
  'draft.saved': 'Saved a draft',
  'campaign.approval-requested': 'Asked for approval',
  approved: 'Approved a campaign',
  'later-send-by-allowed': 'Allowed a later send-by time',
  'send-by-notice': 'Staff email about a letter’s deadline',
  cancelled: 'Cancelled a campaign',
  'test-send': 'Sent a test',
  'consent.entered': 'Recorded permission by hand',
  'import.applied': 'Imported contacts',
  'import.undone': 'Took an import back',
  'import.withdrawn': 'Withdrew an import before it started',
  'audience.exported': 'Exported contacts',
  'campaigns.exported': 'Exported campaigns',
  'link-host.added': 'Added a link host',
  'link-host.removed': 'Removed a link host',
  'link-host.allowed': 'Allowed a link host',
  'link-host.source-added': 'Added a link host source',
  'link-host.source-removed': 'Removed a link host source',
  'brand-kit.saved': 'Saved the brand kit',
  'newsletter.time-zone-changed': 'Changed the newsletter time zone',
  'newsletter.published':'Published a letter to the archive',
  'newsletter.unpublished': 'Took a letter off the archive',
  'sender-check.sent': 'Sent a sender check',
  'sender-check.not-sent': 'Tried a sender check, which was not sent',
  'sender-check.confirmed': 'Confirmed the sender check',
  'sender-check.not-confirmed': 'Tried to confirm a sender check, which did not count',
  'agent.draft-prepared': 'Drafted a newsletter issue for the owner',
};

export function activityWords(action: string, actorType?: string) {
  // An agent only schedules. Whose yes it carried stands beside it.
  const text = action === 'approved' && actorType === 'agent' ? 'Scheduled a campaign' : known[action] ?? action.replace(/[._-]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The notice is recorded before the handoff. Even an acceptance receipt cannot confirm delivery. */
export function sendByNotice(detail: unknown) {
  const state = detail && typeof detail === 'object' && 'state' in detail ? detail.state : undefined;
  switch (state) {
    case 'pending': return {state, text: 'Waiting to send.'};
    case 'accepted': return {state, text: 'The mail service accepted it. Delivery is unconfirmed.'};
    case 'rejected': return {state, text: 'The mail service rejected it.'};
    // Both a lost reply (uncertain) and an unfinished handoff (handoff-unknown) lack a definite answer.
    default: return {state: 'unknown', text: 'Mango can’t tell if the mail service accepted it.'};
  }
}

const refusals: Record<string, string> = {denied: 'Refused', rate_limited: 'Slowed down', error: 'Failed'};

/** The one thing worth saying beside the action: a name, an address, a host, or that a request was turned away. */
export function activityDetail(detail: unknown) {
  const value = (detail && typeof detail === 'object' ? detail : {}) as Record<string, unknown>;
  if (typeof value.outcome === 'string') return refusals[value.outcome] ?? '';
  const until = typeof value.sendBy === 'string' ? `Until ${value.sendBy}` : '';
  if ('approvedByNames' in value) return `${until && `${until}. `}${value.approvedByNames ? `Approved by ${value.approvedByNames}` : 'Allowed by company policy'}`;
  if (until) return until;
  for (const key of ['name', 'destination', 'host', 'subject']) if (typeof value[key] === 'string' && value[key]) return value[key] as string;
  return '';
}
