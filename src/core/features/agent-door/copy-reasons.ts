/** Why copies of one issue failed or were left out, as fixed codes and Mango's own words.
 * A provider's text can hold an address, so none of it is read here. */
const words = {
  provider_refused: 'The mail provider refused the copy. It never left.',
  provider_refused_access: 'The mail provider refused Mango’s access or the sending address. The owner checks the connection in Settings.',
  provider_limit: 'The mail provider’s sending limit was still reached when the last try ended.',
  provider_reported_failure: 'The mail provider reported afterwards that the copy did not go out.',
  mail_connection: 'The mail connection was missing or not working. The owner checks it in Settings.',
  email_too_large: 'The email was too large to send.',
  outcome_unconfirmed: 'No answer arrived before the lookup period ended. The copy may have arrived. It is never sent again.',
  cancelled: 'The issue was cancelled before the copy left.',
  replaced: 'A newer schedule of the issue took its place.',
  send_window_closed: 'The copy was still waiting when the send window closed.',
  products_unavailable: 'The products in the email could not be shown when its turn came.',
  reader_left_out: 'The reader could no longer get it when its turn came: for example they stopped or paused mail, were erased, had another issue too recently or no longer fit the audience. This report does not say which.',
  other: 'Mango recorded a cause this report does not name. Staff see it on the issue page.',
  not_recorded: 'Mango did not record why.',
} as const
type Reason = keyof typeof words
export type CopyRow = { disposition: 'failed' | 'skipped'; code: string | null; reported: number; count: number }

const connection = /^(email_module_unconfigured|mail_off|managed_newsletter_unavailable|managed_mail_purpose_unsupported|sending-|delivery-(events|webhook)-)/
const optedOut = new Set(['company_mail_opted_out', 'business_mail_recipient_opted_out', 'subscriber_unsubscribed'])

function failed({ code, reported }: CopyRow): Reason {
  // An opt-out is the reader's own business, so it shares the words of every other reader reason.
  if (code && optedOut.has(code)) return 'reader_left_out'
  if (code === 'outcome-unconfirmed') return 'outcome_unconfirmed'
  if (reported) return 'provider_reported_failure'
  if (!code) return 'not_recorded'
  if (connection.test(code)) return 'mail_connection'
  if (/(^|_)(429|rate_limited)$/.test(code)) return 'provider_limit'
  if (/_(401|403)$/.test(code)) return 'provider_refused_access'
  if (/_413$/.test(code)) return 'email_too_large'
  return /^(provider_rejected|resend_http_|relay_status_|business_mail_|managed_mail_)/.test(code) ? 'provider_refused' : 'other'
}

function skipped({ code }: CopyRow): Reason {
  if (!code) return 'not_recorded'
  if (code === 'campaign-cancelled') return 'cancelled'
  if (code === 'schedule-replaced') return 'replaced'
  if (code === 'send-window-expired' || code === 'deadline-passed') return 'send_window_closed'
  if (code === 'email-too-large') return 'email_too_large'
  if (code.startsWith('catalog-')) return 'products_unavailable'
  // mango.issues.eligibility tells these apart, in counts, for a reader of reports:eligibility.
  return 'reader_left_out'
}

export function copyReasons(rows: CopyRow[]) {
  const list = (disposition: CopyRow['disposition'], name: (row: CopyRow) => Reason) => {
    const counts = new Map<Reason, number>()
    for (const row of rows) if (row.disposition === disposition) counts.set(name(row), (counts.get(name(row)) ?? 0) + row.count)
    return [...counts].map(([code, count]) => ({ code, count, says: words[code] })).sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
  }
  return { failure_reasons: list('failed', failed), skip_reasons: list('skipped', skipped) }
}

/** `reported` is 1 when the provider said so after the handoff, not in answer to it. */
export const copyReasonRows = `SELECT transport_disposition disposition,
    CASE transport_disposition WHEN 'skipped' THEN skip_reason ELSE last_error_code END code,
    transport_disposition='failed' AND EXISTS(SELECT 1 FROM delivery_facts f WHERE f.recipient_step_id=r.id AND f.kind='failed') reported,
    count(*) count
  FROM recipient_steps r WHERE campaign_id=? AND revision_id=? AND channel='email' AND transport_disposition IN ('failed','skipped')
  GROUP BY 1,2,3`
