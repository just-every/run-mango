import type { Step } from '@/core/app/client/lib/types';
import { deliverySummary, goesOnByItself, type CampaignResults, type DispositionCount } from '../result-model';

const reasons: Record<string,string> = {
  'channel-not-subscribed':'unsubscribed, suppressed or without confirmed consent',
  'contact-erased':'contact removed', 'contact-merged':'duplicate contact merged', dormant:'no recent activity',
  'recent-product-purchase':'recent product purchase', 'unresolved-refund':'unresolved refund', 'unresolved-return':'unresolved return',
  'recipient-timezone-unknown-or-stale':'recipient time zone unknown or evidence expired',
  'recipient-country-unknown':'recipient country unknown', 'sender-not-registered':'SMS sender not registered',
  'destination-changed-after-preparation':'destination changed before handoff', 'schedule-replaced':'schedule replaced',
  'source-unavailable':'audience source unavailable',
  'deadline-passed':'send window closed', 'send-window-expired':'never sent, the send-by time came first', 'frequency-window':'had another message too recently',
  'campaign-cancelled':'campaign cancelled', unsubscribed:'unsubscribed', suppressed:'suppressed',
  'not-subscribed':'not subscribed', 'not-eligible':'no longer eligible', 'inclusion-rule':'no longer matches audience',
  'quiet-hours-deadline':'quiet hours extend beyond send window', 'timezone-unknown':'recipient time zone unknown',
  'timezone-stale':'recipient time zone evidence expired', 'country-unknown':'recipient country unknown',
  'sender-unregistered':'SMS sender not registered', 'destination-changed':'reader moved to a new address',
};
/** Both mean that the send-by time came before the copy's turn. */
const lateReasons = ['send-window-expired','deadline-passed'];
/** The owner's words for a hold whose recorded name is a code. */
export const pauseWords = (reason: string) => reason === 'agent-authority' ? 'an agent scheduled this, and its permission to send or the review is missing' : reason === 'company-mail-limit' ? 'the sending limit' : reason;
export function dispositionLabel(bucket: DispositionCount) {
  if (bucket.disposition === 'skipped') return `Skipped — ${bucket.reason ? reasons[bucket.reason] ?? bucket.reason.replaceAll('-', ' ') : 'reason not recorded'}`;
  return ({queued:'Queued','handed-off':'Handed off',accepted:'Accepted',delivered:'Delivered',bounced:'Bounced',failed:'Failed','handoff-unknown':'No clear answer from the mail service'} as Record<string,string>)[bucket.disposition] ?? bucket.disposition;
}
/** `late` names the steps that cannot reach everybody before their send-by time, `stopped` says that the minute job stands still. */
export function overallResult(results:CampaignResults, steps:Step[], late:Set<string>, stopped:boolean, formatDate:(value:string)=>string) {
  const sent = results.steps.filter(step => step.state === 'Sent').length;
  // A step with unclear copies has nothing left to send, so it is not counted among those still to come.
  const finished = sent + results.steps.filter(step => step.state === 'Unclear').length;
  // Cancellation stops remaining work. It can coexist with confirmed deliveries.
  const incomplete = results.steps.some(step => step.outcomesComplete === false);
  const cancelledWithHandoffs = results.steps.some(step => step.state === 'Cancelled' &&
    step.counts.some(row => ['handed-off', 'accepted', 'delivered', 'bounced', 'handoff-unknown'].includes(row.disposition)));
  const parts: string[] = [];
  const delivered = results.steps.flatMap(step => step.counts).filter(row => row.disposition === 'delivered')
    .reduce((total, row) => total + row.count, 0);
  const failures = results.steps.flatMap(step => step.failures);
  if (!incomplete && !cancelledWithHandoffs && !failures.length) {
    parts.push(finished > sent ? `No copies remain to send in ${finished} of ${results.steps.length} steps.` : `${sent} of ${results.steps.length} steps sent.`);
  }
  const lookupEnded = failures.some(failure => failure.code === 'outcome-unconfirmed');
  const unclear = results.steps.some(step => step.unclearCount);
  if (delivered || sent || incomplete || unclear || failures.length) parts.push(deliverySummary(delivered));
  if (incomplete) parts.push('Mango cannot verify all provider handoff records. Keep confirmed deliveries. A gap adds no copies or failures.');
  if (lookupEnded) parts.push('Failed includes copies whose lookup expired.');
  if (failures.length) parts.push('Check each failure reason below.');
  if (incomplete || unclear || lookupEnded) {
    parts.push('If delivery is uncertain, the copy may have arrived. Review the original provider’s records with the owner. Do not resend. Recheck this revision if new evidence arrives.');
  }
  for (const outcome of results.steps) {
    const step = steps.find(step => step.id === outcome.stepId);
    if (!step) continue;
    if (outcome.state === 'Missed') {
      const unsent = outcome.expiredQueuedCount + outcome.counts.filter(row => row.disposition === 'skipped' && lateReasons.includes(row.reason ?? '')).reduce((sum,row) => sum+row.count,0);
      parts.push(`Step ${step.sequence} missed its send window (closed ${formatDate(step.dispatchUntil ?? step.sendByAt)}); ${unsent} ${unsent === 1 ? 'message was' : 'messages were'} not sent.`);
    } else {
      const expired = outcome.expiredQueuedCount + outcome.counts.filter(row => row.disposition === 'skipped' && lateReasons.includes(row.reason ?? '')).reduce((sum,row) => sum + row.count,0);
      if (expired) parts.push(`Step ${step.sequence} left ${expired} ${expired === 1 ? 'message' : 'messages'} unsent when its send window closed (${formatDate(step.dispatchUntil ?? step.sendByAt)}).`);
      if (outcome.state === 'Completed') {
        parts.push(`Step ${step.sequence} ${outcome.outcomesComplete === false ? 'has finished' : 'completed without a recorded provider handoff'}.`);
      } else if (outcome.state === 'Failed') {
        parts.push(`Step ${step.sequence} is marked Failed.`);
      } else if (outcome.state === 'Unclear') {
        parts.push(`Step ${step.sequence} has ${outcome.unclearCount} unclear ${outcome.unclearCount === 1 ? 'handoff' : 'handoffs'}.`);
      } else if (outcome.state !== 'Sent') parts.push(`Step ${step.sequence} ${outcome.state === 'Scheduled' ? 'is scheduled' : outcome.state === 'Sending' ? 'is sending or awaiting confirmation' : goesOnByItself(outcome) ? stopped ? 'waits. Mango has stopped looking for letters to send, so it may not go on by itself' : `waits for the sending limit and goes on by itself${late.has(step.id) ? ', but not everybody can get it in time' : '. You need not do anything'}` : `is ${outcome.state.toLowerCase()}`}.`);
    }
  }
  return parts.join(' ');
}
