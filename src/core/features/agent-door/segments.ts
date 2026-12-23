import type { Platform } from '@/core/shared/platform'
import { defineTool, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { createSegmentEvaluator } from '../audience/segment-evaluation'
import { installationDormancyPolicy } from '../audience/dormancy-policy'
import type { NewsletterDesk } from './newsletter-desk'
import { audienceExclusions, checkedDefinition, definitionInput, describeSegment, safeLabel, segmentInput, segmentSchemas } from './segment-definition'
import { unmatchedTags } from './segment-tags'
import { handoverInput } from './segment-handover'
import { changeSegment, managedSegment, segmentConflict } from './segment-changes'

const segmentId = { type: 'string', pattern: '^[0-9A-HJKMNP-TV-Z]{26}$', description: 'The segment_id from creation or owner handover.' }
const standard = () => [{ class: 'standard' as const, facts: { measure: 1 } }]
const resolveTarget = (platform: Platform) => async (args: Record<string, unknown>, ctx: ToolContext) => {
  if (!args.segment_id) return null
  const record = await managedSegment(platform, ctx, String(args.segment_id), args.handover_id,
    args.action ? 'segments:write' : 'segments:read')
  return { kind: 'audience-segment', id: record.id }
}

export const segmentPreview = (platform: Platform, desk: () => NewsletterDesk) => defineTool({
  name: 'mango.segments.preview', title: 'Inspect a newsletter segment and count eligible readers',
  description: 'Pass a proposed definition or a saved segment_id. For a handover, first preview a proposal and give the owner the decision ID. Then include handover_id with segment_id. Membership applies inclusion and exclusions. eligible_count is the native email estimate after exclusions and suppressions. audience_exclusions says why readers were left out: frequency-window means messaged in the past 24 hours, which waiting clears, or an earlier send with an unknown outcome, which it does not. A false consent_scope_matches blocks approval for the whole selection even with a positive estimate. unmatched_tags lists tags in the rules that no contact has ever held, with similar tags that exist: with eq or contains such a rule matches nobody, and with neq everybody. Null counts are unavailable. No members are returned.',
  scope: 'segments:read', readOnly: true, untrusted: true, classes: ['standard'], clauses: ['SEG-001', 'SEG-002', 'AUD-002'],
  inputSchema: {
    type: 'object', additionalProperties: false, $defs: segmentSchemas,
    properties: { definition: definitionInput, segment_id: segmentId, handover_id: handoverInput },
    oneOf: [{ required: ['definition'], properties: { segment_id: false, handover_id: false } }, { required: ['segment_id'], properties: { definition: false } }],
  },
  outputSchema: { type: 'object' }, target: resolveTarget(platform), classify: standard,
  async run(args, ctx) {
    const saved = args.segment_id ? await managedSegment(platform, ctx, String(args.segment_id), args.handover_id) : null
    const identity = saved ? { segment_id: saved.id, revision: saved.revision, saved_at: saved.at } : {}
    if (saved && !saved.current && saved.before) return { result: { ...identity, state: 'retired', ...describeSegment(saved.before) } }
    const now = ctx.now()
    const value = saved?.current ?? await checkedDefinition(ctx.db, segmentInput(args.definition), now)
    const evaluator = createSegmentEvaluator(platform, new Date(now))
    const generation = await evaluator.repository.sourceGeneration()
    const evaluation = await evaluator.prepare(value)
    const work = desk()
    const [sender, dormancy, members, unmatched] = await Promise.all([
      work.loadSender(), installationDormancyPolicy(ctx.db),
      evaluation.status === 'available' ? evaluation.members().then(rows => rows.length) : null,
      unmatchedTags(ctx.db, value, safeLabel),
    ])
    const counts = await work.authoring.audience({ ...value, channels: ['email'], messageCategory: 'newsletter',
      senderName: sender.displayName, dormancyPolicyJson: JSON.stringify(dormancy) }, true)
    const stale = generation !== await evaluator.repository.sourceGeneration()
    if (saved && args.handover_id) {
      const latest = await managedSegment(platform, ctx, saved.id, args.handover_id)
      if (latest.revision !== saved.revision) throw segmentConflict()
    }
    const available = !stale && members !== null && counts.status === 'ok'
    return { result: {
      ...identity, state: saved ? 'active' : 'proposed', ...describeSegment(value), as_of: new Date(now).toISOString(),
      member_count: available ? members : null,
      status: stale ? 'stale' : members === null ? 'unavailable' : counts.status,
      candidate_count: available ? counts.candidateCount : null,
      excluded_count: available ? counts.excludedCount : null,
      eligible_count: available ? counts.eligibleCount : null,
      audience_exclusions: available && 'exclusions' in counts ? audienceExclusions(counts.exclusions) : null,
      consent_scope_matches: available && counts.eligibleCount && 'consentScopeMatches' in counts ? counts.consentScopeMatches ?? null : null,
      ...(unmatched.length ? { unmatched_tags: unmatched } : {}),
    } }
  },
})

export const manageSegment = (platform: Platform) => defineTool({
  name: 'mango.segments.manage', title: 'Save or reverse a newsletter segment',
  description: 'Create with a definition. Edit by replacing the full definition. For edit, retire or reverse, copy segment_id and revision from mango.segments.preview. Reverse undoes the latest change only. With handover_id, edit or reverse your own latest edit. Retirement stays with the creator. Use segment_id as audience_id and revision as segment_revision in mango.issues.draft. Existing drafts keep their copied rules. No consent, tracking or delivery changes.',
  scope: 'segments:write', readOnly: false, classes: ['standard'], clauses: ['SEG-001', 'SEG-002', 'SURFACE-002'],
  inputSchema: {
    type: 'object', additionalProperties: false, $defs: segmentSchemas, required: ['action'],
    properties: { action: { enum: ['create', 'edit', 'retire', 'reverse'] }, definition: definitionInput,
      segment_id: segmentId, handover_id: handoverInput, revision: { type: 'string', format: 'uuid' } },
    oneOf: [
      { properties: { action: { const: 'create' }, segment_id: false, handover_id: false, revision: false }, required: ['definition'] },
      { properties: { action: { const: 'edit' } }, required: ['segment_id', 'revision', 'definition'] },
      { properties: { action: { enum: ['retire', 'reverse'] }, definition: false }, required: ['segment_id', 'revision'] },
    ],
  },
  outputSchema: { type: 'object' }, target: resolveTarget(platform),
  async classify(args, ctx, completed) {
    // The door skips target resolution for a completed mutation.
    if (completed && args.handover_id) await resolveTarget(platform)(args, ctx)
    return standard()
  },
  async summary(args, ctx) {
    const prior = args.segment_id ? await managedSegment(platform, ctx, String(args.segment_id), args.handover_id, 'segments:write') : null
    if (args.handover_id && (args.action === 'retire' || (args.action === 'reverse' && prior?.editedUnder !== args.handover_id))) throw segmentConflict()
    if (prior?.revision !== args.revision || (prior && !prior.current && args.action !== 'reverse')) throw segmentConflict()
    const requested = args.definition ? segmentInput(args.definition) : args.action === 'reverse' ? prior?.before : null
    const next = requested && await checkedDefinition(ctx.db, requested, ctx.now())
    return { items: [
      prior ? `Change segment ${prior.id} at revision ${prior.revision}` : 'Create a private newsletter segment',
      ...(args.handover_id ? [`Newsletter handover ${args.handover_id}`] : []),
      next ? `${next.name} — ${describeSegment(next).summary}` : 'Retire this segment and retain its rules.',
      'Existing campaign rules and approvals stay unchanged.',
    ] }
  },
  async run(args, ctx) {
    const target = args.segment_id ? { id: String(args.segment_id), revision: String(args.revision), handoverId: args.handover_id as string | undefined } : null
    const change = args.definition ? segmentInput(args.definition) : args.action === 'reverse' ? 'reverse' : 'retire'
    const result = await changeSegment(platform, ctx, target, change)
    return { result, undo: { id: result.segment_id, revision: result.revision } }
  },
  async undo(saved, ctx) {
    await changeSegment(platform, ctx, saved as { id: string; revision: string }, 'reverse')
  },
})
