import type { Platform } from '@/core/shared/platform'
import { loadLinkHosts } from '../settings/link-hosts'
import { allowedLinkHost } from '../settings/link-hosts-validation'

const unlisted = 'A link to a host the owner has not allowed stops an issue until they allow it, on the issue’s review page or in Settings → Allowed link hosts. You cannot allow one.'

/** Whether an issue may link to the company's own website, known before anything is written. */
export async function newsletterLinks(platform: Platform, allowedSites: string[]) {
  const hosts = await loadLinkHosts(platform)
  const missing = [...new Set(allowedSites.map(site => new URL(site).hostname))].filter(host => !allowedLinkHost(host, hosts))
  return { own_website_missing: missing,
    next: missing.length ? `Before you link to ${missing.join(' or ')}, ask the owner to allow it. ${unlisted}`
      // An empty list means that Mango knows no website, not that the company's own may be linked to.
      : allowedSites.length ? unlisted : `Mango does not know the company’s website yet. Ask the owner which one the letters link to, and to allow it before you write the first issue. ${unlisted}` }
}
