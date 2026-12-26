import { flowMessage } from './flow-revisions';
import { samePersonGotCopy } from './marketing-history';

type Copy = 'r' | 'recipient_steps';

// A definite refusal clears the attempt fence. A remaining fence or receipt
// on a legacy queued row needs reconciliation, never cancellation credit.
export const noReceipt = (row: Copy) => `${row}.provider_message_id IS NULL AND ${row}.provider_accepted_at IS NULL
  AND ${row}.handed_off_at IS NULL AND ${row}.sending_accepted_at IS NULL AND ${row}.delivered_at IS NULL AND ${row}.bounced_at IS NULL`;
export const noHandoff = (row: Copy) => `${row}.handoff_started_at IS NULL AND ${noReceipt(row)}`;

/** A fresh public confirmation after a withdrawal starts a new subscription. A confirmed
 * move does not. The copy was frozen at creation, even if its deadline changed later.
 * If both signup and confirmation came after expiry, check when the reader actually left. */
export const rejoined = (row: Copy) => `EXISTS (
  SELECT 1 FROM contact_history h JOIN consent_evidence e ON e.contact_id=h.contact_id AND h.id=e.id||'_resubscribed'
  WHERE h.contact_id=${row}.contact_id AND h.kind='resubscribed' AND h.occurred_at>${row}.created_at
    AND e.channel='email' AND e.confirmed_at IS NOT NULL
    AND (e.occurred_at<=${row}.send_by_at OR EXISTS (
      SELECT 1 FROM audience_signup_requests signup JOIN surviving_opt_outs o ON o.destination_hash=signup.destination_hash
      WHERE signup.id=e.id AND o.channel='email' AND o.occurred_at BETWEEN ${row}.created_at AND ${row}.send_by_at)))`;

export const subscriptionEnded = (row: Copy) => `(${row}.channel='email' AND ${rejoined(row)}
  AND NOT ${flowMessage(row + '.revision_id')})`;

/** Only an untried copy can follow a completed move of its own reader. Dispatch also
 * reads restrictions for both addresses and starts the whole handoff check again. */
export const canFollowReader = (row: Copy, to: string) => `(${row}.attempt_count=0 AND ${row}.first_attempt_at IS NULL AND ${row}.provider IS NULL
  AND EXISTS (SELECT 1 FROM reader_address_changes moved
    JOIN contacts c ON c.id=moved.contact_id AND c.email=moved.to_email AND c.email_status='subscribed' AND c.merge_lock IS NULL
    JOIN contact_email_addresses a ON a.contact_id=c.id AND a.email=moved.to_email AND a.channel_status='subscribed'
    WHERE moved.contact_id=${row}.contact_id AND moved.state='done' AND moved.from_email=${row}.destination AND moved.to_email=${to}
      AND EXISTS (SELECT 1 FROM consent_evidence e WHERE e.contact_id=c.id AND e.channel='email' AND e.destination=a.email AND e.confirmed_at IS NOT NULL)
      AND NOT ${samePersonGotCopy(row, 'moved.to_email')}))`;

/** Use the selected subscribed address for the pace as well as the count. Only dispatch
 * can actually move the copy. A pending request leaves the original address in force. */
export const waitingAddress = `(SELECT current.id FROM contacts ct JOIN contact_email_addresses current ON current.contact_id=ct.id
  JOIN contact_email_addresses old ON old.contact_id=ct.id AND old.email=r.destination
  WHERE ct.id=r.contact_id AND ct.email_status='subscribed' AND ct.merge_lock IS NULL
    AND current.id=(SELECT id FROM contact_email_addresses WHERE contact_id=ct.id AND channel_status='subscribed'
      ORDER BY channel_status_at DESC LIMIT 1)
    AND (current.email=r.destination OR (old.channel_status='non-subscribed' AND ${canFollowReader('r', 'current.email')})))`;

export const waitingCopy = `r.channel='email' AND r.transport_disposition='queued' AND ${noHandoff('r')}
  AND r.subject_test_variant IS NULL AND NOT ${rejoined('r')} AND NOT ${flowMessage('r.revision_id')}`;

/** The proposed deadline must also be later than the copy's own. */
export const openCopy = `${waitingCopy} AND r.send_by_at>? AND ${waitingAddress} IS NOT NULL`;
