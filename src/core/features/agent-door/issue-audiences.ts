import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { newsletterInclusionRuleJson } from '@/core/features/campaigns/create-draft'
import { savedSegmentColumns, type SavedSegment } from '@/core/features/audience/segments'
import { confirmedOptIns, optInWindow } from './confirmed-opt-ins.ts'

export const newsletterAudienceId = 'newsletter'

async function newsletterAudience(db: D1Database) {
  const row = await db.prepare("SELECT list_name AS name FROM newsletter_first_content WHERE id='newsletter'").first<{ name: string }>()
  return { id: newsletterAudienceId, name: row?.name ?? 'Newsletter subscribers', kind: 'newsletter' as const }
}

export async function draftAudience(db: D1Database, id: string) {
  if (id === newsletterAudienceId) return { inclusionRuleJson: newsletterInclusionRuleJson, exclusionRulesJson: '[]' }
  return db.prepare(`SELECT ${savedSegmentColumns} FROM audience_segments WHERE id=?`).bind(id).first<SavedSegment>()
}

/** A draft with no recorded choice (written before 0118, or with no audience_id) is the newsletter list when its rules are. */
const newsletterRules = (rules: { inclusionRuleJson: string; exclusionRulesJson: string }) => {
  try { return JSON.stringify(JSON.parse(rules.inclusionRuleJson)) === newsletterInclusionRuleJson && JSON.parse(rules.exclusionRulesJson).length === 0 }
  catch { return false }
}

export async function audienceIdentity(db: D1Database, id: string | null, rules: { inclusionRuleJson: string; exclusionRulesJson: string }) {
  if (id === null) return newsletterRules(rules) ? newsletterAudience(db) : { id, name: null, kind: 'custom' as const }
  if (id === newsletterAudienceId) return newsletterAudience(db)
  const row = await db.prepare('SELECT name FROM audience_segments WHERE id=?').bind(id).first<{ name: string }>()
  return { id, name: row?.name ?? null, kind: 'saved_segment' as const }
}

export const issueAudiences = defineTool({
  name: 'mango.audiences.list',
  title: 'List audiences and their confirmed opt-ins',
  description: 'Discover the newsletter list and saved audience segments. Pass an id to mango.issues.draft. Read the selected draft’s audience counts with mango.issues.review. '
    + 'confirmed_opt_ins counts distinct email addresses confirmed per list over a [from,to) UTC window (the 30 whole UTC days before today when left out), by confirmation date, '
    + 'with as_of, source, definition, coverage, the window\'s confirmation rate as numerator/denominator, and the pending, unconfirmed, duplicate and single opt-in records left out. '
    + 'Its status is complete (a zero is a real zero), partial (the window starts before Mango\'s coverage or is still open), no_source (Mango holds no records for that list) or read_failure (no count). '
    + 'Counts only: no address or name is returned.',
  scope: 'campaigns:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['CAMP-002', 'SEG-001'],
  inputSchema: {
    type: 'object',
    properties: {
      from: { type: 'string', description: 'Window start, inclusive: a UTC date (YYYY-MM-DD) or an ISO instant ending in Z.' },
      to: { type: 'string', description: 'Window end, exclusive: a UTC date (YYYY-MM-DD) or an ISO instant ending in Z. Defaults to the start of today (UTC).' },
      list: { type: 'string', minLength: 1, maxLength: 160, description: 'Count one list only, by its consent category, such as newsletter.' },
    },
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args, { db }) {
    const now = Date.now(), window = optInWindow(args, now)
    const [newsletter, segments, optIns] = await Promise.all([
      newsletterAudience(db),
      db.prepare('SELECT id,name FROM audience_segments ORDER BY name,id').all<{ id: string; name: string }>(),
      confirmedOptIns(db, window, typeof args.list === 'string' ? args.list : undefined, now),
    ])
    return { result: { audiences: [newsletter, ...segments.results.map(segment => ({ ...segment, kind: 'saved_segment' }))], confirmed_opt_ins: optIns } }
  },
})
