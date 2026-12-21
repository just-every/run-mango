import { ulid } from '@/core/shared/ids'
import type { Platform } from '@/core/shared/platform'
import { campaignAssetKey } from '../campaign-assets/limits'
import { findCampaignAsset, insertCampaignAsset } from '../campaign-assets/repository'
import { imageDigest, validateCampaignImage } from '../campaign-assets/upload-routes'
import { landingImageExists } from '../audience/landing-pages/publication'
import { changed, invalid } from './form-record'

async function decode(encoded: string) {
  let bytes
  try {
    bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
  } catch { throw invalid('Pass a complete base64 image without a data URL prefix.') }
  const header = validateCampaignImage(bytes)
  if ('error' in header) throw invalid('Invalid social image. Use a complete JPEG, PNG, GIF or WebP within the native size limits.')
  return { header, bytes, sha256: await imageDigest(bytes) }
}

export async function draftImage(platform: Platform, args: Record<string, unknown>) {
  if (typeof args.image_base64 === 'string') {
    if (args.image_sha256 !== undefined) throw invalid('Choose one social image.')
    return (await decode(args.image_base64)).sha256
  }
  if (typeof args.image_sha256 !== 'string' || !await landingImageExists(platform, args.image_sha256)) {
    throw invalid('Pass image_base64 or the image_sha256 of an available Mango image.')
  }
  return args.image_sha256
}

// Bytes stay in the private draft until approved. The public media route
// requires the asset record, inserted only with a successful publication.
export async function publicationImage(platform: Platform, hash: string, encoded: string | null, agent: string) {
  const db = platform.database.$client
  const key = campaignAssetKey(hash)
  const stored = await platform.blobs.head(key)
  if (await findCampaignAsset(db,hash)) {
    if (!stored) throw changed()
    return []
  }
  if (!encoded) throw changed()
  const { header, bytes, sha256 } = await decode(encoded)
  if (sha256 !== hash) throw changed()
  if (!stored) await platform.blobs.put(key, bytes, { httpMetadata: { contentType: header.contentType } })
  return [insertCampaignAsset(db, { id: ulid(), sha256, ...header, bytes: bytes.byteLength, source: 'upload',
    createdBy: agent, createdAt: Date.now() }, true)]
}
