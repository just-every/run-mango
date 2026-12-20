import { ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { confirmationMethods, describeSignupCohort, signupCohortSchema, signupSources, type SignupCohort } from '../audience/signup-cohort'
import { firstOrigin, rankedConfirmations } from '../audience/signup-confirmations'

export const signupCohortInput = {
  type: 'object', additionalProperties: false,
  description: 'Copy list, source and confirmed_by from one signup_cohorts row. Use window.from and coverage.through for from and to, including UTC milliseconds. Omit audience_id.',
  required: ['from', 'to', 'list', 'source', 'confirmed_by'],
  properties: {
    from: { type: 'string', minLength: 24, maxLength: 24 }, to: { type: 'string', minLength: 24, maxLength: 24 },
    list: { type: 'string', minLength: 1, maxLength: 160, pattern: '^[A-Za-z0-9_-]+$' },
    source: { type: 'string', enum: [...signupSources] },
    confirmed_by: { type: 'string', enum: [...confirmationMethods] },
  },
}

// A reversible scope, never a snapshot of the members. Colons cannot occur in a list or origin.
export function signupAudienceId(scope: SignupCohort) {
  return ['signup', Date.parse(scope.from), Date.parse(scope.to), scope.list, scope.source, scope.confirmed_by].join(':')
}

function readId(id: string) {
  const [, start, end, list, source, confirmed_by] = id.split(':')
  const from = new Date(Number(start)).toJSON(), to = new Date(Number(end)).toJSON()
  const parsed = signupCohortSchema.safeParse({ from, to, list, source, confirmed_by })
  return parsed.success && signupAudienceId(parsed.data) === id ? parsed.data : null
}

export function signupIdentity(scope: SignupCohort) {
  return { kind: 'signup_cohort' as const, id: signupAudienceId(scope), name: describeSignupCohort(scope), signup_cohort: scope }
}

// Older Workers strip unknown predicate properties. A distinct field makes them
// refuse this rule before they can count ordinary topic subscribers.
export function signupRules(scope: SignupCohort) {
  return cohortRules(scope, 'signupCohort')
}

function cohortRules(scope: SignupCohort, field: 'signupCohort' | 'topic') {
  const topic = { sourceType: 'contact', field, channel: 'email', topicId: scope.list, comparator: 'eq', value: true, signupCohort: scope }
  return { messageCategory: scope.list, inclusionRuleJson: JSON.stringify({ version: 1, operator: 'all', predicates: [topic] }), exclusionRulesJson: '[]' }
}

export function savedSignupAudience(id: string, revision: { inclusionRuleJson: string; exclusionRulesJson: string }) {
  const scope = readId(id)
  if (!scope) return null
  // Recognize the original topic encoding on read, including after erasure.
  const matches = (rules: ReturnType<typeof signupRules>) => rules.inclusionRuleJson === revision.inclusionRuleJson
    && rules.exclusionRulesJson === revision.exclusionRulesJson
  return matches(signupRules(scope)) || matches(cohortRules(scope, 'topic')) ? signupIdentity(scope) : null
}

/** Only recorded, unambiguous buckets can be selected. A subsequent erasure can empty an existing draft. */
export async function signupSelection(db: D1Database, args: Record<string, unknown>) {
  const id = typeof args.audience_id === 'string' ? args.audience_id : undefined
  if (args.signup_cohort === undefined && !id?.startsWith('signup:')) return
  const field = args.signup_cohort === undefined ? 'audience_id' : 'signup_cohort'
  const refused = (reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })
  if (id && args.signup_cohort !== undefined) throw refused('Choose either audience_id or signup_cohort.')
  const scope = id ? readId(id) : signupCohortSchema.safeParse(args.signup_cohort).data
  if (!scope || Date.parse(scope.to) > Date.now()) throw refused('Choose a valid, closed signup window from mango.newsletter.report.')
  const row = await db.prepare(`WITH ${rankedConfirmations()}, origins AS (
    SELECT ${firstOrigin} FROM confirmations e WHERE e.position=1 GROUP BY e.list,e.destination
  ) SELECT 1 FROM origins WHERE source=? AND confirmed_by=? LIMIT 1`)
    .bind(Date.parse(scope.from), Date.parse(scope.to), scope.list, scope.list, scope.source, scope.confirmed_by).first()
  if (!row) throw refused('No confirmed signups match this scope. Check mango.newsletter.report.')
  return scope
}
