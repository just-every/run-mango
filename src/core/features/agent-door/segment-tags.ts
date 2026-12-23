import type { SegmentDefinition } from '../audience/segment-store'

type Rule = { field?: string; value?: unknown; predicate?: Rule; predicates?: Rule[]; groups?: Rule[] }
const tagsIn = (rule: Rule): string[] => [
  ...(rule.field === 'tags' && typeof rule.value === 'string' ? [rule.value] : []),
  ...[rule.predicate, ...(rule.predicates ?? []), ...(rule.groups ?? [])].flatMap(part => part ? tagsIn(part) : []),
]

/** Tags a definition names that no contact has ever held, each with the held tags its text is part of.
 * A shortened tag name otherwise looks like a rule that works and leaves nobody out. */
export async function unmatchedTags(db: D1Database, value: SegmentDefinition, safe: (tag: string) => boolean) {
  const named = [...new Set([JSON.parse(value.inclusionRuleJson), ...JSON.parse(value.exclusionRulesJson)].flatMap(tagsIn))]
  if (!named.length) return []
  const { results } = await db.prepare(`SELECT t.value tag FROM contact_history h,json_each(h.detail,'$.tags') t WHERE h.kind='incumbent-profile'
    UNION SELECT t.value FROM integration_contact_profiles p,json_each(p.tags_json) t
    UNION SELECT tag FROM contact_tag_overrides WHERE present=1`).all<{ tag: string }>()
  const held = results.map(row => row.tag), known = new Set(held)
  return named.filter(tag => !known.has(tag)).map(tag => ({ tag,
    similar: held.filter(other => safe(other) && other.toLowerCase().includes(tag.toLowerCase())).sort().slice(0, 5) }))
}
