import type { Platform } from '@/core/shared/platform'
import type { CampaignRevisionSnapshot } from '../lifecycle/types'
import { demoLinkOrigin } from '../bootstrap/demo-links'
import { inspectEmailHtml, localMediaUrl } from '../campaigns/email-html-policy'
import { messageFallbackKeys, renderMessageContent } from '../campaigns/message-content'
import { annotatedCatalog, catalogReadAt, catalogStops } from '../campaigns/catalog-notes'
import { catalogTextValues } from '../campaigns/catalog-blocks'
import { previewDocument, sanitizeEmailPreview } from '../campaigns/ui/sanitize-email-preview'
import { relayAddsFooter, withoutFooter } from '../company-mail/content'
import { shownDeliveryCatalog } from '../lifecycle/catalog-delivery'
import { analyticsContext } from '../settings/analytics-policy'
import { cardText } from './card-text'

/** A saved letter as its readers would get it now, for a page only the owner opens. It is rendered by the code that
 * prepares each email. Shop text ends up in `document` and `text` alone, and neither goes to an agent. */
export async function letterPreview(platform: Platform, { revision: saved }: CampaignRevisionSnapshot) {
  const relay = relayAddsFooter(platform.config), mediaOrigin = platform.config.publicBaseUrl.origin
  const test = saved.subjectTest
  const revision = { ...saved, ...(test ? { emailSubject: test.subjects[test.defaultVariant] } : {}), ...(relay ? withoutFooter(saved) : {}) }
  const reading = await shownDeliveryCatalog(platform, revision.emailBody)
  const catalog = annotatedCatalog(revision.emailBody, reading)
  const rendered = renderMessageContent(revision, {
    catalog, analytics: analyticsContext(revision),
    values: Object.fromEntries(messageFallbackKeys(revision, 'email', {}).map(key => [key, `[${key === 'displayName' ? 'name' : key}]`])),
    unsubscribeUrl: 'https://preview.invalid/unsubscribe/example',
    preferenceUrl: revision.preferenceLinkEnabled && !relay ? 'https://preview.invalid/preferences/example' : undefined,
  })
  // Pictures from the shop and from Mango load. Any other address could tell its owner that this page was opened.
  const pictures = new Set(Object.values(catalog).flatMap(value => value.items.flatMap(item => item.image ? [item.image] : [])))
  const approvable = !inspectEmailHtml(revision.emailBody, mediaOrigin, demoLinkOrigin(platform.config)).issues.length
  const preview = sanitizeEmailPreview(rendered.html, src => pictures.has(src) || localMediaUrl(src, mediaOrigin), approvable, mediaOrigin)
  return {
    document: previewDocument(preview.html, true, mediaOrigin),
    text: catalogTextValues(cardText(revision.emailText, revision.physicalAddress), catalog),
    pictures: [...pictures], otherPictures: preview.imagesBlocked, footerAdded: relay,
    readAt: catalogReadAt(reading), stop: reading.skipped && catalogStops[reading.skipped],
  }
}
export type LetterPreview = Awaited<ReturnType<typeof letterPreview>>
