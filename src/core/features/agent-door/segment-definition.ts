import { ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { prepareSegment, segmentBodySchema, type SegmentDefinition } from '../audience/segment-store'
import { summarizeAudienceRules } from '../campaigns/audience-summary'

// Use the editor's versioned language, restricted to audience facts. In particular
// a contact ID list, name, address, arbitrary event path or link is never a rule here.
// Tags and groups brought from another tool are named in people's own words and languages.
const letters = 'A-Za-z0-9\\u00C0-\\u1FFF\\u3040-\\uD7FF'
export const label = { type: 'string', minLength: 1, maxLength: 80, pattern: `^(?!.*(?:[0-9][ ._:#-]*){7})[${letters}][${letters} _.,:#?!&'()+-]*$` }
const safe = new RegExp(label.pattern)
export const safeLabel = (text: string) => text.length <= label.maxLength && safe.test(text)
/** Say why readers were left out. Staff can write any rule reason, so an unsafe label becomes audience-rule. */
export function audienceExclusions(rows?: { reason: string; count: number }[] | null) {
  if (!rows) return null
  const counts = new Map<string, number>()
  for (const { reason, count } of rows) {
    const shown = safeLabel(reason) ? reason : 'audience-rule'
    counts.set(shown, (counts.get(shown) ?? 0) + count)
  }
  return [...counts].map(([reason, count]) => ({ reason, count }))
}
const channel = { enum: ['email', 'sms'] }
const equality = { enum: ['eq', 'neq'] }
const numeric = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte']
const days = { type: 'integer', minimum: 1, maximum: 3650 }
const condition = (field: string, comparator: object, value: object, extra = {}) => {
  const properties = { sourceType: { const: field === 'count' ? 'order' : 'contact' }, field: { const: field }, comparator, value, ...extra }
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false }
}
const predicates = { type: 'array', maxItems: 50, items: { $ref: '#/$defs/predicate' } }
const group = {
  operator: { enum: ['all', 'any'] }, predicates,
  groups: { type: 'array', maxItems: 50, items: { $ref: '#/$defs/group' } },
}
const version = { const: 1 }
export const segmentSchemas = {
  predicate: { oneOf: [
    condition('tags', { enum: ['eq', 'neq', 'contains'] }, label),
    condition('emailStatus', equality, { enum: ['subscribed', 'pending', 'non-subscribed', 'unsubscribed', 'suppressed'] }),
    condition('consent', equality, { type: 'boolean' }, { channel }),
    condition('topic', equality, { type: 'boolean' }, { channel, topicId: label }),
    condition('clicked', equality, { type: 'boolean' }, { channel, lookbackDays: days }),
    condition('property', { enum: [...numeric, 'contains', 'on', 'before', 'after', 'within_last', 'not_within_last'] },
      { anyOf: [label, { type: 'string', format: 'date' }, { type: 'boolean' }, { type: 'number', minimum: -999999, maximum: 999999 }] }, { property: label }),
    condition('count', { enum: numeric }, { type: 'integer', minimum: 0, maximum: 999999 }, { lookbackDays: days }),
  ] },
  group: { type: 'object', properties: group, required: ['operator', 'predicates'], additionalProperties: false },
}
export const definitionInput = {
  type: 'object', additionalProperties: false, required: ['name', 'inclusion', 'exclusions'],
  description: 'Use non-personal labels. Nested all/any groups, up to five levels and 50 conditions. A tags condition compares the whole tag name, capitals included: contains means the reader has exactly this tag, never part of its name. Use the editor’s typed properties. An empty exclusions array explicitly clears exclusions.',
  properties: {
    name: label,
    inclusion: { type: 'object', properties: { version, ...group }, required: ['version', 'operator', 'predicates'], additionalProperties: false },
    exclusions: { type: 'array', maxItems: 50, items: {
      type: 'object', required: ['version', 'reason', 'predicate'], additionalProperties: false,
      properties: { version, reason: label, predicate: { $ref: '#/$defs/predicate' } },
    } },
  },
}

export function segmentInput(input: unknown): SegmentDefinition {
  const { name, inclusion, exclusions } = input as Record<string, unknown>
  return { name: name as string, inclusionRuleJson: JSON.stringify(inclusion), exclusionRulesJson: JSON.stringify(exclusions) }
}

export async function checkedDefinition(db: D1Database, input: SegmentDefinition, now: number) {
  const parsed = segmentBodySchema.safeParse(input)
  if (parsed.success) {
    const { value } = await prepareSegment(db, parsed.data, new Date(now))
    if (value) return value
  }
  throw new ToolRefusal('invalid_arguments', 'Check the segment groups, typed property comparisons and exclusions.', { field: 'definition' })
}

export function describeSegment(value: SegmentDefinition) {
  const { name, inclusionRuleJson, exclusionRulesJson } = value
  return {
    definition: { name, inclusion: JSON.parse(inclusionRuleJson), exclusions: JSON.parse(exclusionRulesJson) },
    summary: summarizeAudienceRules(inclusionRuleJson, exclusionRulesJson),
  }
}
