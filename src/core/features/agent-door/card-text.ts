import { parsePersonalisationToken } from '../campaigns/authoring-tokens'

/** An email's text as the person who decides reads it: the address in full, the reader's name and links in words. */
export function cardText(text: string, physicalAddress: string) {
  return text.replace(/\{\{([\s\S]*?)\}\}/g, (token, inner: string) => {
    const parsed = parsePersonalisationToken(inner)
    if (!parsed) return token
    if (parsed.managed) return parsed.managed === 'physical_address' ? physicalAddress : 'each reader’s own link'
    return `[${parsed.key === 'displayName' ? 'name' : parsed.key}, or “${parsed.fallback}”]`
  })
}
