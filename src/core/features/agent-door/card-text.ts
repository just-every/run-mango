import { parsePersonalisationToken } from '../campaigns/authoring-tokens'
import { parseEmailHtml, type EmailNode } from '../campaigns/email-html-parse'
import { mobileOverrides } from '../campaigns/email-mobile'
import { htmlToText } from '../campaigns/authoring-content'

/** What a flow email says. Its plain-text part is written separately in the flow editor and most readers never see it,
 * so the words come from the HTML part, with the plain-text part after them when it says something else.
 * A yes can come days after the question and holds only while this card reads the same, so its lines stay as they were. */
export function messageText({ html, text }: { html: string; text: string }) {
  const read = htmlToText(html, 'legacy'), words = (value: string) => value.replace(/\s+/g, '')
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

/** Words an email shows only while the pointer rests on something, or null when it has none. */
export function cardHover(html: string) {
  const found = new Set<string>()
  const visit = (node: EmailNode) => {
    if (node.kind !== 'element') return
    const title = node.attributes.get('title')?.trim()
    if (title) found.add(`“${title}”`)
    node.children.forEach(visit)
  }
  parseEmailHtml(html).nodes.forEach(visit)
  return [...found].join(' , ') || null
}

const wordsIn = (node: EmailNode): string => node.kind === 'text' ? node.text : node.kind !== 'element' ? ''
  : node.tag === 'img' ? ` ${node.attributes.get('alt')?.trim() || 'a picture'} ` : `${node.children.map(wordsIn).join('')} `

/** The blocks an email leaves out on phones or on computers, with where they do show, or null when it has none.
 * The text above holds them like any other words. */
export function cardHidden(html: string, physicalAddress: string) {
  const { nodes, mobile } = parseEmailHtml(html), found: string[] = []
  const visit = (node: EmailNode, phone: boolean, computer: boolean) => {
    if (node.kind !== 'element') return
    const name = node.attributes.get('class')
    const noPhone = phone || mobileOverrides(mobile?.settings ?? [], name, 'mobile').hidden
    const noComputer = computer || mobileOverrides(mobile?.settings ?? [], name, 'desktop').hidden
    if (noPhone !== phone || noComputer !== computer) found.push(`“${cardText(wordsIn(node), physicalAddress).replace(/\s+/g, ' ').trim()}” (${
      noPhone && noComputer ? 'shown to nobody' : noPhone ? 'only on computers' : 'only on phones'})`)
    node.children.forEach(child => visit(child, noPhone, noComputer))
  }
  nodes.forEach(node => visit(node, false, false))
  return found.join(' , ') || null
}

/** Marks that change the reading direction have no shape of their own, so the person who decides sees each one by name. */
export const showMarks = (text: string) => text.replace(/[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,
  mark => `[direction mark U+${mark.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`)

/** An email's text as the person who decides reads it: the address in full, the reader's name and links in words. */
export function cardText(text: string, physicalAddress: string) {
  return showMarks(text).replace(/\{\{([\s\S]*?)\}\}/g, (token, inner: string) => {
    const parsed = parsePersonalisationToken(inner)
    if (!parsed) return token
    if (parsed.managed) return parsed.managed === 'physical_address' ? physicalAddress : 'each reader’s own link'
    return `[${parsed.key === 'displayName' ? 'name' : parsed.key}, or “${parsed.fallback}”]`
  })
}
