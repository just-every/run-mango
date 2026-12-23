import type { Platform } from '@/core/shared/platform'
import { companyMailRelay } from '../company-mail/connection'
import { localScheduleTime } from '../lifecycle/schedule'
import { newsletterTimeZone } from '../settings/newsletter-time-zone'
import { digest } from './identity'
import { senderReasonText } from './reason-text'
import { relaySignedReason, type SenderInspection } from './types'

type Stored = { observed_at: number; expires_at: number; reason: string }
export type SenderCheckEnd = {
  /** null when the provider or DNS records could not be read, so nobody can say. */
  in_force: boolean | null
  /** The exact end of an owner's check. null when there is no check, or its end is not a fixed date. */
  ends_at: string | null
  /** The same end on the clock of `time_zone`, the newsletter's own. */
  local_ends_at: string | null
  time_zone: string
  says: string
  /** null when an owner has nothing to renew, because Run Edit Run sends the newsletters. */
  renew_url: string | null
  how_to_renew: string
}

/** One moment for a sentence: exact, and as the newsletter's own clock shows it. */
export const readMoment = (at: string | number, timeZone: string) => {
  const moment = new Date(at)
  return `${moment.toISOString()} (${localScheduleTime(moment, timeZone)} ${timeZone})`
}

/** Whether a failed inspection means the provider or DNS could not be read, which proves nothing about the check. */
export const inspectionUnread = (inspection?: SenderInspection) => !inspection || inspection.provider.state === 'unknown'
  || (inspection.provider.state === 'passed' && inspection.dns.state === 'unknown')

/** When the sender check that lets newsletters out ends. The only place that works out this date.
 * It reads stored evidence, so it never contacts the provider, renews or confirms anything.
 * Pass the result of an inspection made just before to have it say what the provider and DNS show now. */
export async function senderCheckEnd(platform: Platform, now: number, inspected?: { inspection?: SenderInspection }): Promise<SenderCheckEnd> {
  const origin = platform.config.publicBaseUrl.origin, db = platform.database.$client, renew_url = `${origin}/app/settings`
  const [latest, { timeZone: time_zone }] = await Promise.all([
    db.prepare(`SELECT o.observed_at,o.expires_at,json_extract(o.result_json,'$.reason') reason
      FROM sender_verification_state s JOIN sender_verification_observations o ON o.id=s.observation_id
      WHERE s.id=? AND s.revoked_at IS NULL AND o.binding_digest=s.binding_digest AND o.configuration_digest=s.configuration_digest`)
      .bind(await digest(['marketing-sender', origin])).first<Stored>(),
    newsletterTimeZone(db),
  ])
  // Run Edit Run's own answer stands in for an owner's check, and Mango asks for it again before each send.
  if (companyMailRelay(platform.config)) {
    const signed = latest?.reason === relaySignedReason && latest.expires_at > now
    const in_force = inspected ? inspected.inspection?.ready || null : signed || null
    return { in_force, ends_at: null, local_ends_at: null, time_zone, renew_url: null,
      how_to_renew: 'There is nothing to renew. Run Edit Run signs newsletters as the company’s own domain, and Mango asks it again before each send.',
      says: 'Run Edit Run sends the newsletters, so no owner’s sender check is needed and there is no end date.'
        + (in_force ? '' : inspected ? ` It did not confirm the sender just now. ${senderReasonText(inspected.inspection?.reason ?? 'relay-unreachable')}`
          : ' Mango has no current answer from it yet. mango.setup.status asks it.') }
  }
  const stored = latest && ['owner-confirmed', 'authentication-observed'].includes(latest.reason) ? latest : null
  const renewal = { time_zone, renew_url, how_to_renew: `An owner opens ${renew_url}, sends a new check under Sender identity, and presses “Yes, it reached my inbox” in the email that arrives. `
    + 'That starts a new 30 days, also while the earlier check is still in force. An agent cannot do this.' }
  if (!stored) return { in_force: false, ends_at: null, local_ends_at: null, ...renewal,
    says: 'No sender check is in force, so no newsletter is sent. Nobody has done one, or the last one stopped counting because the sender, mail provider, its API key or DNS records changed or failed.' }
  const end = new Date(stored.expires_at), reads = readMoment(stored.expires_at, time_zone), lapsed = stored.expires_at <= now
  const failing = !lapsed && inspected && !inspected.inspection?.ready
  const unread = failing && inspectionUnread(inspected.inspection)
  const in_force = lapsed ? false : unread ? null : !failing
  const live = unread ? ' Mango could not read the mail provider or DNS records just now, so it cannot say whether newsletters can go out at this moment.'
    : failing ? ' The mail provider or DNS records do not pass right now, so no newsletter is sent until they do.' : ''
  if (stored.reason !== 'owner-confirmed') return { in_force, ends_at: null, local_ends_at: null, ...renewal,
    says: `A receiving mailbox confirmed this sender, not an owner. That evidence ${lapsed ? 'ended at' : 'counts until'} ${reads}. Mango reads it again itself, so there is no fixed end date.${live}` }
  return { in_force, ends_at: end.toISOString(), local_ends_at: localScheduleTime(end, time_zone), ...renewal,
    says: lapsed ? `The owner’s sender check ended at ${reads}. No newsletter is sent until an owner renews it.`
      : `The owner’s sender check lasts until ${reads}, or ends sooner if the sender, mail provider, its API key or DNS records change. After that no newsletter is sent until an owner renews it.${live}` }
}
