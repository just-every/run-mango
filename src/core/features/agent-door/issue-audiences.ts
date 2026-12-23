import type { NewsletterDesk } from './newsletter-desk.ts'
import { installationDormancyPolicy } from '../audience/dormancy-policy'
import { savedSignupAudience, signupCohortInput, signupIdentity, signupRules, signupSelection } from './signup-audience.ts'
import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { newsletterInclusionRuleJson } from '@/core/features/campaigns/create-draft'
import { confirmedOptIns, optInWindow } from './confirmed-opt-ins.ts'

export const newsletterAudienceId = 'newsletter'

async function newsletterAudience(db: D1Database) {
  const row = await db.prepare("SELECT list_name AS name FROM newsletter_first_content WHERE id='newsletter'").first<{ name: string }>()
  return { id: newsletterAudienceId, name: row?.name ?? 'Newsletter subscribers', kind: 'newsletter' as const }
}

// The picker and campaign review expose live segment information only for
// staff selections and the creator. A handover always goes through preview.
// Unversioned draft requests may only copy staff selections.
const visible = "(created_by NOT GLOB 'agent:*' OR created_by=?)"
function visibleSegment(db: D1Database, id: string, agent?: string) {
  return db.prepare(`SELECT name,inclusion_rule_json inclusionRuleJson,exclusion_rules_json exclusionRulesJson
    FROM audience_segments WHERE id=? AND ${visible}`).bind(id, agent ? 'agent:' + agent : null)
    .first<{ name: string; inclusionRuleJson: string; exclusionRulesJson: string }>()
}

export async function draftAudience(db: D1Database, id: string, previewBy?: string) {
  if (id === newsletterAudienceId) return { inclusionRuleJson: newsletterInclusionRuleJson, exclusionRulesJson: '[]' }
  const segment = await visibleSegment(db, id, previewBy)
  return segment && { inclusionRuleJson: segment.inclusionRuleJson, exclusionRulesJson: segment.exclusionRulesJson }
}

/** A draft with no recorded choice (written before 0118, or with no audience_id) is the newsletter list when its rules are. */
const newsletterRules = (rules: { inclusionRuleJson: string; exclusionRulesJson: string }) => {
  try { return JSON.stringify(JSON.parse(rules.inclusionRuleJson)) === newsletterInclusionRuleJson && JSON.parse(rules.exclusionRulesJson).length === 0 }
  catch { return false }
}

export async function audienceIdentity(db: D1Database, agent: string, id: string | null, rules: { inclusionRuleJson: string; exclusionRulesJson: string }) {
  if (id === null) return newsletterRules(rules) ? newsletterAudience(db) : { id, name: null, kind: 'custom' as const }
  if (id === newsletterAudienceId) return newsletterAudience(db)
  if (id.startsWith('signup:')) return savedSignupAudience(id, rules) ?? { id: null, name: null, kind: 'custom' as const }
  const row = await visibleSegment(db, id, agent)
  const changed = row && (row.inclusionRuleJson !== rules.inclusionRuleJson || row.exclusionRulesJson !== rules.exclusionRulesJson)
  return { id, name: changed ? null : row?.name ?? null, kind: 'saved_segment' as const,
    ...(changed ? { rules_changed: true, note: 'These counts use the copied rules. Select the segment again to use its new rules.' } : {}) }
}

export const issueAudiences = (desk: () => NewsletterDesk) => defineTool({
  name: 'mango.audiences.list',
  title: 'List audiences and their confirmed opt-ins',
  description: 'Discover the newsletter list, staff selections and your segments. Use mango.segments.preview for handovers and include segment_revision when drafting from a managed segment. Read the selected draft’s audience counts with mango.issues.review. '
    + 'For a read-only preview of the newsletter, a saved segment or a signup cohort, pass only its audience_id and inspect preview.eligible_count for the current sender. '
    + 'audience_exclusions says why readers were left out: frequency-window means messaged in the past 24 hours, which waiting clears. An earlier send with an unknown outcome counts as received from its handoff. A false consent_scope_matches blocks approval. '
    + 'confirmed_opt_ins counts distinct email addresses confirmed per list over a [from,to) UTC window (the 30 whole UTC days before today when left out), by confirmation date, '
    + 'with as_of, source, definition, coverage, the window\'s confirmation rate as numerator/denominator, and the pending, unconfirmed, duplicate and single opt-in records left out. '
    + 'Its status is complete (a zero is a real zero), partial (the window starts before Mango\'s coverage or is still open), no_source (Mango holds no records for that list) or read_failure (no count). '
    + 'Counts only: no address or name is returned.',
  scope: 'campaigns:read',
  readOnly: true,
  untrusted: true,
  classes: ['standard'],
  clauses: ['CAMP-002', 'SEG-001'],
  inputSchema: {
    type: 'object',
    properties: {
      audience_id: { type: 'string', minLength: 1, maxLength: 256, description: 'Preview only. Use newsletter, a saved segment ID or a signup_cohorts row ID from mango.newsletter.report.' },
      signup_cohort: signupCohortInput,
      from: { type: 'string', description: 'Window start, inclusive: a UTC date (YYYY-MM-DD) or an ISO instant ending in Z.' },
      to: { type: 'string', description: 'Window end, exclusive: a UTC date (YYYY-MM-DD) or an ISO instant ending in Z. Defaults to the start of today (UTC).' },
      list: { type: 'string', minLength: 1, maxLength: 160, description: 'Count one list only, by its consent category, such as newsletter.' },
    },
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(args, { db, agent }) {
    if (args.audience_id !== undefined || args.signup_cohort !== undefined) {
      const scope = await signupSelection(db, args)
      if (args.from !== undefined || args.to !== undefined || args.list !== undefined) {
        throw new ToolRefusal('invalid_arguments', 'Pass only an audience_id or signup_cohort for preview.')
      }
      const id = args.audience_id as string
      const rules = scope ? signupRules(scope) : await draftAudience(db, id, agent.id)
      if (!rules) throw new ToolRefusal('invalid_arguments', 'Choose an audience from mango.audiences.list.')
      const identity = scope ? signupIdentity(scope) : await audienceIdentity(db, agent.id, id, rules)
      const work = desk()
      const [sender, dormancy] = await Promise.all([work.loadSender(), installationDormancyPolicy(db)])
      const { counts, exclusions, consent_scope_matches } = await work.emailAudience({ messageCategory: 'newsletter', ...rules, senderName: sender.displayName, dormancyPolicyJson: JSON.stringify(dormancy) })
      return { result: { preview: { ...identity, ...counts }, audience_exclusions: exclusions, consent_scope_matches } }
    }
    const now = Date.now(), window = optInWindow(args, now)
    const [newsletter, segments, optIns] = await Promise.all([
      newsletterAudience(db),
      db.prepare(`SELECT id,name FROM audience_segments WHERE ${visible} ORDER BY name,id`)
        .bind('agent:' + agent.id).all<{ id: string; name: string }>(),
      confirmedOptIns(db, window, typeof args.list === 'string' ? args.list : undefined, now),
    ])
    return { result: { audiences: [newsletter, ...segments.results.map(segment => ({ ...segment, kind: 'saved_segment' }))], confirmed_opt_ins: optIns } }
  },
})
