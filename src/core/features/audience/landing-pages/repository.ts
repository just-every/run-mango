import type { Platform } from '@/core/shared/platform';
import { installation, landingHeld, visibleLanding } from './authority';
import { type LandingPage } from './model';

const fields = `id,slug,template,title,description,privacy_url AS privacyUrl,image_sha256 AS imageSha256,
  has_download AS hasDownload,challenge_enabled AS challengeEnabled,published_at AS publishedAt,unpublished_at AS unpublishedAt`;

export async function listLandingPages(db: D1Database, site: Platform['agentInstallation']) {
  return (await db.prepare(`SELECT ${fields}, (${visibleLanding}) AS visible FROM signup_landing_pages p ORDER BY published_at DESC,id DESC`)
    .bind(...installation(site)).all<LandingPage & {visible:number}>()).results;
}

export function findPublishedLandingPage(db: D1Database, slug: string, site: Platform['agentInstallation']) {
  return db.prepare(`SELECT ${fields} FROM signup_landing_pages p WHERE slug=? AND ${visibleLanding}`).bind(slug,...installation(site)).first<LandingPage>();
}

/** Published pages that are closed for the moment, never one that was withdrawn. */
export async function heldLandingPages(db: D1Database, site: Platform['agentInstallation'], slug?: string) {
  return (await db.prepare(`SELECT p.id,p.slug,p.title,${landingHeld} AS reason,
      (SELECT f.agent_id FROM signup_form_revisions f WHERE f.form_id=p.id AND f.published_at=p.published_at) AS agent
    FROM signup_landing_pages p WHERE reason IS NOT NULL ${slug === undefined ? '' : 'AND p.slug=?'} ORDER BY p.published_at DESC LIMIT 50`)
    .bind(...installation(site),...installation(site),...(slug === undefined ? [] : [slug]))
    .all<{id:string; slug:string; title:string; reason:'paused'|'policy_changed'|'policy_expired'; agent:string|null}>()).results;
}

/** Match the original signup and the currently confirmed email. A later opt-out,
 * suppression, erasure or resubscription invalidates the old download. */
export function authorizedLandingDownload(db: D1Database, confirmationId: string, tokenDigest: string, now: number, slug?: string) {
  return db.prepare(`SELECT p.id,p.slug
    FROM consent_confirmations f
    JOIN consent_evidence e ON e.id=f.consent_evidence_id AND e.contact_id=f.contact_id
    JOIN signup_landing_captures l ON l.consent_id=e.id
    JOIN signup_landing_pages p ON p.id=l.page_id
    JOIN contacts c ON c.id=e.contact_id
    JOIN contact_email_addresses a ON a.contact_id=c.id AND a.email=e.destination
    WHERE f.id=? AND f.token_digest=? AND f.expires_at>?
      AND f.channel='email' AND e.channel='email' AND e.confirmed_at=f.confirmed_at
      AND c.merge_lock IS NULL AND c.email_status='subscribed' AND a.channel_status='subscribed'
      AND a.channel_status_at=f.confirmed_at
      AND p.has_download=1 AND p.unpublished_at IS NULL AND (? IS NULL OR p.slug=?)`
  ).bind(confirmationId,tokenDigest,now,slug??null,slug??null).first<{id: string; slug: string}>();
}
