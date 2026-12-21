import type { Platform } from '@/core/shared/platform'
import { ulid } from '@/core/shared/ids'
import { campaignAssetKey } from '../../campaign-assets/limits'
import { findCampaignAsset } from '../../campaign-assets/repository'
import { senderIdentitySchema, senderProfileSchema, postalAddressWait } from '../../settings/sender-validation'
import { relaySubscribeSiteKey } from '../signup-security'
import type { landingInput } from './model'

type Actor = { type: 'operator' | 'agent'; id: string }
export type Guard = { sql: string; values: (string | number | null)[] }
const unrestricted: Guard = { sql: '1', values: [] }

export function landingBlocker(platform: Platform, challenge: boolean) {
  if (!senderIdentitySchema.safeParse(platform.config.mailSender).success) {
    return { error: 'sender_not_configured', detail: senderProfileSchema.safeParse(platform.config.mailSender).success
      ? postalAddressWait.replace('Sending waits', 'Publishing a signup page waits') : 'Complete your sender profile before publishing.' }
  }
  if (challenge && !platform.config.signupTurnstile && !relaySubscribeSiteKey(platform)) {
    return { error: 'verification_unavailable', detail: 'Configure signup verification before publishing with verification enabled.' }
  }
}

export async function landingImageExists(platform: Platform, hash: string) {
  return Boolean(await findCampaignAsset(platform.database.$client, hash) && await platform.blobs.head(campaignAssetKey(hash)))
}

// Every publication uses the same public record and activity log. A replacement
// can only advance the exact active page. A retired slug stays retired.
export async function publishLanding(db: D1Database, input: ReturnType<typeof landingInput.parse>, options: {
  id: string; now: number; actor: Actor; download: boolean
  previous?: number; revision?: string; guard?: Guard; after?: D1PreparedStatement[]
}) {
  const { id, now, actor, previous, revision, guard = unrestricted } = options
  const [created] = await db.batch([
    db.prepare(`INSERT INTO signup_landing_pages
      (id,slug,template,title,description,privacy_url,image_sha256,has_download,challenge_enabled,published_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${guard.sql}
      ON CONFLICT(slug) ${previous === undefined ? 'DO NOTHING' : `DO UPDATE SET
        template=excluded.template,title=excluded.title,description=excluded.description,
        privacy_url=excluded.privacy_url,image_sha256=excluded.image_sha256,published_at=excluded.published_at
        WHERE id=excluded.id AND published_at=? AND unpublished_at IS NULL AND has_download=0 AND challenge_enabled=1`}
      RETURNING id`).bind(id,input.slug,input.template,input.title,input.description,input.privacyUrl,input.imageSha256,
        Number(options.download),Number(input.challengeEnabled==='true'),now,...guard.values,...(previous === undefined ? [] : [previous])),
    db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'signup-landing-page',id,'signup.landing.published',?,?,?, ?,?
      FROM signup_landing_pages WHERE id=? AND changes()=1`)
      .bind(ulid(),`signup-landing-published:${revision ?? id}`,actor.type,actor.id,
        JSON.stringify({template:input.template,challengeEnabled:Number(input.challengeEnabled==='true'),revision}),now,now,id),
    ...options.after ?? [],
  ])
  return created.results.length === 1
}

export async function unpublishLanding(db: D1Database, slug: string, actor: Actor, guard = unrestricted) {
  const now = Date.now()
  const [updated] = await db.batch([
    db.prepare(`UPDATE signup_landing_pages SET unpublished_at=? WHERE slug=? AND unpublished_at IS NULL
      AND (${guard.sql}) RETURNING id`).bind(now,slug,...guard.values),
    db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,'signup-landing-unpublished:'||id,'signup-landing-page',id,'signup.landing.unpublished',?,?,
        json_object('publishedAt',published_at),?,?
      FROM signup_landing_pages WHERE slug=? AND changes()=1`).bind(ulid(),actor.type,actor.id,now,now,slug),
  ])
  return updated.results.length === 1
}
