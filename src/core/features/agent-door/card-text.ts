import { parsePersonalisationToken } from '../campaigns/authoring-tokens'
import { parseEmailHtml, type EmailNode } from '../campaigns/email-html-parse'
import { htmlToText } from '../campaigns/authoring-content'

/** What a flow email says. Its plain-text part is written separately in the flow editor and most readers never see it,
 * so the words come from the HTML part, with the plain-text part after them when it says something else. */
export function messageText({ html, text }: { html: string; text: string }) {
  const read = htmlToText(html), words = (value: string) => value.replace(/\s+/g, '')
  return words(read) === words(text) ? text : `${read}\n\nThe plain-text version says something else:\n\n${text}`
}

/** Every picture in an email with its address and description, or null when it has none. An email's text leaves them out. */
export function cardPictures(html: string) {
  const found = new Set<string>()
  const visit = (node: EmailNode) => {
    if (node.kind !== 'element') return
    const alt = node.attributes.get('alt')?.trim()
    if (node.tag === 'img') found.add(`${node.attributes.get('src') ?? 'no address'} (${alt ? `described as “${alt}”` : 'no description'})`)
    node.children.forEach(visit)
  }
  parseEmailHtml(html).nodes.forEach(visit)
  return [...found].join(' , ') || null
}

/** An email's text as the person who decides reads it: the address in full, the reader's name and links in words. */
export function cardText(text: string, physicalAddress: string) {
  return text.replace(/\{\{([\s\S]*?)\}\}/g, (token, inner: string) => {
    const parsed = parsePersonalisationToken(inner)
    if (!parsed) return token
    if (parsed.managed) return parsed.managed === 'physical_address' ? physicalAddress : 'each reader’s own link'
    return `[${parsed.key === 'displayName' ? 'name' : parsed.key}, or “${parsed.fallback}”]`
  })
}
