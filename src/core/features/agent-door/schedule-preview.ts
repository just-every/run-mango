import type { ClassAndFacts, Runtime, ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { matchingRefs } from '../../../vendor/base/agent-door/people.ts'
import { usage, usageToday } from '../../../vendor/base/agent-door/audit.ts'
import { policyRefusal, policyState } from '../../../vendor/base/agent-door/policy-store.ts'
import { decide } from '../../../vendor/base/agent-door/policy/decide.ts'
import { waitsForFirstYes } from './first-yes.ts'
import { savedSignupAudience, signupRules } from './signup-audience.ts'
import { subjectTestSize, type SubjectTest } from '../campaigns/subject-test'

// Old topic-based cohorts remain readable. Only the exact current list
// encoding and category can authorize a new commitment.
export function schedulableAudience(id: string | null | undefined,
  revision: { inclusionRuleJson: string; exclusionRulesJson: string; messageCategory: string }): id is string {
  if (!id) return false
  if (!id.startsWith('signup:')) return true
  const cohort = savedSignupAudience(id, revision)?.signup_cohort
  return !!cohort && revision.messageCategory === cohort.list && signupRules(cohort).inclusionRuleJson === revision.inclusionRuleJson
}

export function scheduleClasses(campaign: string, recipients: number): ClassAndFacts[] {
  return [
    { class: 'commitment', facts: { measure: 0, currency: 'USD', counterparty: 'known' } },
    { class: 'external', facts: { measure: recipients, counterparty: 'known' } },
    { class: 'live', facts: { measure: 1, service: `email:${campaign}` } },
  ]
}

export function testPreview(test: SubjectTest, eligible: number | null) {
  const sample = eligible === null ? null : subjectTestSize(test, eligible)
  return { ...test, sample, remainder: sample === null ? null : eligible! - sample,
    metric: 'unique non-automated click rate before cutoff', index_base: 0,
    cutoff_from: 'later of scheduled time and approval', default_if: ['missing-handoffs', 'below-threshold', 'tied'] }
}

// Mango's human door admits the current owner. An open retrospective
// review needs someone who can actually see and act on that record.
export async function canReview(rt: Runtime, ctx: ToolContext, reviewers: string[]) {
  return (await matchingRefs(rt, ctx.person, ctx.person.id, reviewers)).length > 0
}

export async function pendingSchedules(ctx: ToolContext, revision: string, digest?: string) {
  const row = await ctx.db.prepare(`SELECT count(*) pending,
      count(*) FILTER (WHERE json_extract(saved,'$.args.review_digest')=?) matching
    FROM agent_door_approvals WHERE state='pending'
      AND json_extract(saved,'$.tool') IN ('mango.issues.schedule','mango.issues.delegate')
      AND json_extract(saved,'$.principal.agent.id')=?
      AND json_extract(saved,'$.args.revision_id')=? AND json_extract(saved,'$.expires_at')>?`)
    .bind(digest ?? null, ctx.agent.id, revision, new Date(ctx.now()).toISOString())
    .first<{pending: number; matching: number}>()
  return { pending_approvals: row!.pending, matching_digest: row!.matching }
}

// Advisory only. Reuse the door's decision and daily ledger without reserving
// recipients, opening a review or treating a read grant as a send grant.
export async function schedulePreview(rt: Runtime, ctx: ToolContext, campaign: string, recipients: number | null,
  delegated: boolean, retrospective: boolean, enabled = true) {
  const scope = delegated ? 'campaigns:delegate' : 'campaigns:send'
  const classes = scheduleClasses(campaign, recipients ?? 0)
  return decisionPreview(rt,ctx,classes,scope,delegated ? 'mango.issues.delegate' : 'mango.issues.schedule',
    // The kinds mango.issues.schedule and mango.issues.delegate ask the owner about.
    !delegated ? 'mango.newsletter' : enabled ? 'mango.newsletter-delegated' : null,delegated,retrospective,recipients !== null)
}

export async function decisionPreview(rt: Runtime, ctx: ToolContext, classes: ClassAndFacts[], scope: string,
  tool: string, kind: string | null, checkReviewer: boolean, retrospective = false, known = true) {
  const state = await policyState(rt)
  const refusal = policyRefusal(rt, state, classes.map(item => item.class))
  const document = state.document
  const decision = document && decide({ document, revision: state.revision,
    call: { seed: rt.options.seed, specialist: ctx.agent.specialist ?? null, agent: ctx.agent.id, classes },
    usageToday: usageToday(await usage(rt, document, { person: ctx.person, agent: ctx.agent, scopes: [...ctx.scopes] })),
  })
  const policy = !state.business || !ctx.consent ? 'paired_business_required'
    : refusal ? refusal.code : !document || !decision || !known ? 'unknown'
    : document.spend && 'caps' in document.spend ? 'spend_caps_not_enforced'
    : decision.result
  const firstYes = !!decision && policy === decision.result && await waitsForFirstYes(rt, ctx, state, tool, kind, decision)
  const disposition = firstYes ? 'approval' : policy
  const reviewer = disposition !== 'review' || !checkReviewer || await canReview(rt, ctx, document?.reviewers ?? [])
  return { tool, required_scope: scope,
    scope_present: ctx.scopes.includes(scope), disposition, reviewer_available: disposition === 'review' && checkReviewer ? reviewer : null,
    policy_revision: state.revision,
    review_mode: disposition === 'review' ? retrospective ? 'retrospective' : 'pre_send' : null,
    // The policy lets it run, and the owner has not yet said yes to this kind of mail. A lasting yes there ends the asking.
    requires_approval: disposition === 'approval', first_yes: firstYes, reserved: false }
}
