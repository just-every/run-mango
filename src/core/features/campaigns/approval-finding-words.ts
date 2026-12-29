import { outsideSwitchPlace } from '@/core/features/company-mail/words';
import { titleCase } from '@/core/app/client/lib/format';
import { plainServiceText } from '@/core/app/client/ui/product-copy';

/** The words the review page and the agent door use for one approval finding. */
export function readableKind(kind:string, detail = '') {
  if (kind === 'audience.eligible' && detail === untimedAudience) return 'Audience before scheduling';
  if(kind==='schedule.recipient-local-fallback')return 'Newsletter time zone fallback';
  if(kind==='schedule.recipient-local-cutoff')return 'Recipient-local approval cutoff';
  if(kind.startsWith('schedule.recipient-local-'))return 'Recipient-local send time';
  if(kind==='audience.source-freshness')return 'Refresh store data';
  if(kind==='message.email-consent-scope')return 'Match email consent category and sender';
  if(kind==='company-mail.outside')return 'Mail to people outside your company';
  if(kind==='schedule.pace')return 'Time to reach everybody';
  if(kind==='schedule.overlap')return 'Another letter is near';
  if(kind==='schedule.series')return 'A series writes to some of these readers';
  if(kind==='company-mail.unchecked')return 'Who confirmed a subscription';
  if(kind.startsWith('company-mail.'))return 'Run Edit Run mail limits';
  if(kind.startsWith('mail.sender'))return 'Email delivery connection';
  if(kind.startsWith('sms.sender'))return 'SMS delivery connection';
  if(kind === 'experiment.subject-lines') return 'Subject-line test';
  if(kind.startsWith('message.email-subject-length.variant.')) return 'Subject line length';
  const labels:Record<string,string>={'message.email-image-alt':'Image descriptions','message.email-heading-order':'Heading order','message.email-link-text':'Descriptive link text','message.email-spam-wording':'Promotional wording','message.email-size-advisory':'Email size advisory','message.email-size':'Email size','campaign.name':'Campaign name','message.email-subject-length':'Email subject length','message.email-identity':'Complete the email','message.email-sender':'Verify your sender','message.email-configured-identity':'Use your configured sender identity','message.email-authentication':'Verify email authentication','message.email-unsubscribe':'Unsubscribe link','message.email-address':'Postal address','message.multipart-equivalence':'Match message links','message.links':'Allowed destinations','message.links.resolved':'Check destination links','message.content':'Email formatting','message.personalisation':'Personalisation fallback text','message.personalisation-unused':'Personalisation without a value','schedule.steps':'Choose a send time and deadline','schedule.timezone':'Choose a valid time zone','audience.structured-rule':'Audience conditions','audience.resolution':'Audience data','audience.eligible':'Eligible contacts','audience.recheck':'Current eligibility','commerce.store.v1':'Store connection'};
  return labels[kind] ?? (kind.startsWith('ai.') ? 'AI writing' : kind.startsWith('audience.') ? 'Audience eligibility' : kind.startsWith('schedule.') ? 'Send schedule' : 'Campaign readiness');
}
export function readableDetail(detail:string) {
  const labels:Record<string,string>={'authentication-unobserved':'Verify this sender in Settings before approval.','verification-not-configured':'Configure sender verification in Settings before approval.','provider-domain-unverified':'Verify the sending domain with your email provider.'};
  return plainServiceText(labels[detail]??leftOutDetail(detail)??detail);
}

/** The exclusions check saves its counts as data, or one saved sentence where the counts are gone. */
function leftOutDetail(detail:string) {
  if(!/^[{"]/.test(detail))return;
  let saved:unknown;
  try{saved=JSON.parse(detail);}catch{return;}
  if(typeof saved==='string')return saved;
  const counts=Object.entries(saved as Record<string,number>);
  return counts.length?`Left out: ${counts.map(([reason,count])=>`${titleCase(reason)} ${count}`).join(', ')}.`:'No matching contact was left out.';
}

export function approvalFindingDescription(finding: {kind: string; detail: string}) {
  return `${readableKind(finding.kind, finding.detail)}: ${readableDetail(finding.detail)}`;
}

const tooRecent = 'messaged too recently';
/** Why the limit alone leaves an audience empty. The time is the last person's, in the newsletter's time zone. */
export function frequencyHeldDetail({count, unclear}: {count: number; unclear: number}, clear: string) {
  return (count ? ` ${count} ${tooRecent}. The contact limit clears for all of them after ${clear}.` : '')
    + (unclear ? ` ${unclear} had an earlier email whose outcome is unknown. It counts as received here and is never sent again.` : '');
}
/** Approval freezes the list, so people held for a day today would miss a letter planned for next week. */
export function frequencyLeftOutDetail({count, clearAt}: {count: number; clearAt: number}, firstSendAt: number, clear: string) {
  return `${count === 1 ? '1 person is' : `${count} people are`} left out only because they were ${tooRecent}. Approval freezes the list without them. `
    + (clearAt < firstSendAt ? `To include them, approve after ${clear}, when the contact limit has cleared for all of them.`
      : `The contact limit clears for all of them after ${clear}, which is after this send time.`);
}
export function valuelessTokenDetail(keys: string[]) {
  return `No reader in this audience has a value for ${keys.join(', ')}, so all of them read the fallback text. A property needs a definition under Settings, Custom properties. displayName is the whole saved name.`;
}
/** The limit is measured when the campaign is checked, so moving the send time cannot clear it. */
export function frequencyNextStep(detail: string) {
  if (detail.includes(tooRecent)) return 'Wait until the time shown, then check again. The limit is measured at each check, so choosing a later send time does not clear it.';
}

export const untimedAudience = 'This draft has no saved send time. Its audience is an estimate.';
export const uncheckedAudience = 'The previous check had no delivery channel to measure.';

/** What the owner does next about a blocking finding. */
export function findingNextStep(kind: string, detail = '') {
  if (kind === 'audience.recheck') return 'Recheck the audience once the current source data is available.';
  if (kind === 'audience.eligible' && detail === untimedAudience) return 'Review the estimate and exclusions. Add a send time when the draft is ready.';
  if (kind === 'audience.eligible' && detail === uncheckedAudience) return 'Refresh the audience and checks to see who qualifies now.';
  const held = kind === 'audience.eligible' && frequencyNextStep(detail);
  if (held) return held;
  // The same check covers the letter's own words and the sender's identity. Only the identity is kept in Settings.
  if (kind === 'message.email-identity' && detail && !/sender name|from email|reply-to email|postal address/.test(detail)) return 'Add it to this draft, save and check again.';
  // The host is allowed; the page behind it does not answer.
  if (kind.startsWith('message.links') && /did not resolve|could not be resolved|returned HTTP/.test(detail)) return 'Open the link in a browser. If the page is missing there too, correct the address in the draft or bring the page online. Otherwise wait a few minutes. Then check again.';
  return kind === 'company-mail.outside' ? `The owner turns on ${outsideSwitchPlace}. The draft waits, then check again.` : kind === 'company-mail.unchecked' ? 'Keep the draft and check again in a few minutes.' : kind === 'company-mail.pace' || kind === 'schedule.pace' ? 'Set a later send-by time or split the audience, then check again.' : kind === 'company-mail.size' ? 'Shorten the email or its subject, then save the draft and check again.' : kind === 'message.email-consent-scope' ? 'Review the recorded consent on the audience’s contact pages, then save the corrected draft and check again.' : kind === 'mail.sender.v1.configured' ? 'Deploy Mango with a mail provider to send. Drafts, previews and imports work here.' : kind === 'message.email-sender' ? 'Open Settings and send the inbox check, then press “Yes, it reached my inbox” in that email.' : kind === 'message.links' || kind === 'message.links.resolved' ? 'Link only to allowed hosts, or allow the host under its link on this review page (owners, admins and managers), then check again.' : kind === 'message.email-identity' || kind === 'message.email-configured-identity' ? 'Open Settings and complete the sender identity, then save this draft and check again.' : kind.startsWith('mail.') || kind.includes('sender') || kind.includes('authentication') ? 'Open Settings and complete sender setup, then save this draft and check again.' : kind === 'audience.source-freshness' ? 'Complete the named source sync, then recheck sources above.' : kind.startsWith('audience.') ? 'Review the audience conditions and contact consent, then save the draft and check again.' : kind.startsWith('schedule.') ? 'Choose a valid send time, time zone and later deadline, then save the draft.' : 'Correct the indicated campaign content or connection, then save the draft and check again.';
}
