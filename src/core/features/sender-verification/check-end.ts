import type { Platform } from '@/core/shared/platform'
import { digest } from './identity'
import type { SenderInspection } from './types'

type Stored = { observed_at: number; expires_at: number; reason: string }
export type SenderCheckEnd = {
  /** null when the provider or DNS records could not be read, so nobody can say. */
  in_force: boolean | null
  /** The exact end of an owner's check. null when there is no check, or its end is not a fixed date. */
  ends_at: string | null
  says: string
  renew_url: string
  how_to_renew: string
}

/** Whether a failed inspection means the provider or DNS could not be read, which proves nothing about the check. */
export const inspectionUnread = (inspection?: SenderInspection) => !inspection || inspection.provider.state === 'unknown'
  || (inspection.provider.state === 'passed' && inspection.dns.state === 'unknown')

/** When the sender check that lets newsletters out ends. The only place that works out this date.
 * It reads stored evidence, so it never contacts the provider, renews or confirms anything.
 * Pass the result of an inspection made just before to have it say what the provider and DNS show now. */
export async function senderCheckEnd(platform: Platform, now: number, inspected?: { inspection?: SenderInspection }): Promise<SenderCheckEnd> {
  const origin = platform.config.publicBaseUrl.origin, renew_url = `${origin}/app/settings`
  const stored = await platform.database.$client.prepare(`SELECT o.observed_at,o.expires_at,json_extract(o.result_json,'$.reason') reason
    FROM sender_verification_state s JOIN sender_verification_observations o ON o.id=s.observation_id
    WHERE s.id=? AND s.revoked_at IS NULL AND o.binding_digest=s.binding_digest AND o.configuration_digest=s.configuration_digest
      AND json_extract(o.result_json,'$.reason') IN ('owner-confirmed','authentication-observed')`)
    .bind(await digest(['marketing-sender', origin])).first<Stored>()
  const renewal = { renew_url, how_to_renew: `An owner opens ${renew_url}, sends a new check under Sender identity, and presses “Yes, it reached my inbox” in the email that arrives. `
    + 'That starts a new 30 days, also while the earlier check is still in force. An agent cannot do this.' }
  if (!stored) return { in_force: false, ends_at: null, ...renewal,
    says: 'No sender check is in force, so no newsletter is sent. Nobody has done one, or the last one stopped counting because the sender, mail provider or DNS records changed or failed.' }
  const end = new Date(stored.expires_at).toISOString(), lapsed = stored.expires_at <= now
  const failing = !lapsed && inspected && !inspected.inspection?.ready
  const unread = failing && inspectionUnread(inspected.inspection)
  const in_force = lapsed ? false : unread ? null : !failing
  const live = unread ? ' Mango could not read the mail provider or DNS records just now, so it cannot say whether newsletters can go out at this moment.'
    : failing ? ' The mail provider or DNS records do not pass right now, so no newsletter is sent until they do.' : ''
  if (stored.reason !== 'owner-confirmed') return { in_force, ends_at: null, ...renewal,
    says: `A receiving mailbox confirmed this sender, not an owner. That evidence ${lapsed ? 'ended at' : 'counts until'} ${end}. Mango reads it again itself, so there is no fixed end date.${live}` }
  return { in_force, ends_at: end, ...renewal,
    says: lapsed ? `The owner’s sender check ended at ${end}. No newsletter is sent until an owner renews it.`
      : `The owner’s sender check lasts until ${end}, or ends sooner if the sender, mail provider or DNS records change. After that no newsletter is sent until an owner renews it.${live}` }
}
