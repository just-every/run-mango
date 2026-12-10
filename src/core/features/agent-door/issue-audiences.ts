import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { newsletterInclusionRuleJson } from '@/core/features/campaigns/create-draft'
import { savedSegmentColumns, type SavedSegment } from '@/core/features/audience/segments'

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
  title: 'List audiences for a newsletter draft',
  description: 'Discover the newsletter list and saved audience segments. Pass an id to mango.issues.draft. Returns audience names and IDs only. Read the selected draft’s audience counts with mango.issues.review.',
  scope: 'campaigns:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['CAMP-002', 'SEG-001'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, { db }) {
    const [newsletter, segments] = await Promise.all([
      newsletterAudience(db),
      db.prepare('SELECT id,name FROM audience_segments ORDER BY name,id').all<{ id: string; name: string }>(),
    ])
    return { result: { audiences: [newsletter, ...segments.results.map(segment => ({ ...segment, kind: 'saved_segment' }))] } }
  },
})
