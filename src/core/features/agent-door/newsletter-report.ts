import { issueCoverage } from './issue-coverage.ts'
import { signupCohorts } from './signup-cohorts.ts'
import { revisionHistory, unknownCampaign } from './revision-history.ts'
import { importedIssues } from './imported-issues.ts'
import { issueResults } from './issue-results.ts'
import { openWork } from './issue-open.ts'
import { lateWork, standsStill } from './issue-late.ts'
import { schedulerObservation } from '../lifecycle/scheduler-observation'
import { issueBounces } from './issue-bounces.ts'
import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { flowAudience } from '@/core/features/campaigns/audience-summary'
import { deliverySummary } from '@/core/features/campaigns/result-model'
import { campaignPerformance } from '@/core/features/insights/campaign-performance-query'
import { companyMailRelay } from '@/core/features/company-mail/connection'
import { listGrowth, listGrowthBetween } from '@/core/features/insights/list-growth'
import { optInWindow } from './confirmed-opt-ins.ts'
import type { NewsletterDesk } from './newsletter-desk.ts'

const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10)

// Capture sources may contain operator details, filenames and free-form text.
const methods = new Set(['operator-recorded','api-capture','landing-page','exit-intent-popup','kiosk',
  'hosted-signup-form','paid-checkout','csv-import','incumbent-held','sample-import','reader-request','address-change'])

type Growth = Awaited<ReturnType<typeof listGrowthBetween>>

function emailChanges(growth: Growth) {
  const changes = new Map<string, { kind: string; source: string; count: number }>()
  for (const row of growth.rows.filter(row => row.channel === 'email')) {
    const source = methods.has(row.method) ? row.method : 'other'
    const key = `${row.kind}\u0000${source}`, entry = changes.get(key) ?? { kind: row.kind, source, count: 0 }
    entry.count += row.count; changes.set(key, entry)
  }
  return [...changes.values()]
}

/** Joins and leaves in the caller's own window. Time before recording began is unknown, never zero. */
async function listWindow(work: NewsletterDesk, args: Record<string, unknown>) {
  const now = Date.now(), { from, to } = optInWindow({ ...args, to: args.to ?? new Date(now).toISOString() }, now)
  const growth = await listGrowthBetween(work.services.database, from, to)
  const email = growth.channels.find(channel => channel.channel === 'email')
  const covered = growth.effectiveFrom !== null && email !== undefined
  return {
    from: new Date(from).toISOString(), to: new Date(to).toISOString(),
    status: !covered ? 'unavailable' : from < Date.parse(growth.coveredFrom) || to > now ? 'partial' : 'complete',
    recorded_from: growth.coveredFrom,
    subscribed_at_start: covered ? email.opening : null, subscribed_at_end: covered ? email.closing : null,
    net: covered ? email.net : null, changes: covered ? emailChanges(growth) : null,
  }
}

/** How the email list stands: counts by status and the last 30 days' joins and leaves by source. Never an address. */
async function listStanding(work: NewsletterDesk, args: Record<string, unknown>) {
  const database = work.services.database
  const [statuses, growth, window] = await Promise.all([
    database.$client.prepare('SELECT email_status status, COUNT(*) count FROM contacts WHERE email IS NOT NULL GROUP BY email_status').all<{ status: string; count: number }>(),
    listGrowth(database, day(29), day(0)),
    args.from === undefined && args.to === undefined ? undefined : listWindow(work, args),
  ])
  const email = growth.channels.find(channel => channel.channel === 'email')
  return {
    contacts_by_status: Object.fromEntries(statuses.results.map(row => [row.status, Number(row.count)])),
    last_30_days: { from: growth.from, to: growth.to, subscribed_at_start: email?.opening ?? null, subscribed_at_end: email?.closing ?? null, net: email?.net ?? 0, changes: emailChanges(growth) },
    ...(window ? { window } : {}),
  }
}

/** Which zeros mean "not measured", so nobody tells the owner that nothing bounced or nobody clicked. */
const cannotSay = (evidence: { relay: boolean; sales: boolean }, clicks: string) => [
  ...(evidence.relay
    ? ['Run Edit Run’s mail does not report what reached an inbox. The copies it took never count in delivered or bounced, whatever happens. accepted says that the mail service took the copy.'] : []),
  ...(clicks === 'tracking_off'
    ? ['Clicks were not counted in this letter, so 0 does not mean that nobody clicked. A sent letter cannot be changed. For the next one ask the owner, then save the draft with tracking_enabled true.'] : []),
  ...(evidence.sales ? [] : ['Mango never received an order or another goal, so observed 0 and attributed 0 do not mean that nobody bought. Ask the owner what was sold.']),
  'unsubscribes counts the link in this letter. Who wrote a mail or left in another tool is only in the list’s own changes: call again with from and to.',
]

/** Whether Run Edit Run's mail carried this letter, and whether any sale could be seen. A letter keeps the service that took it, also after the company changes. */
async function evidenceFor(work: NewsletterDesk, revisionId: string) {
  const { taken, relay, sales } = (await work.services.database.$client.prepare(`SELECT count(*) taken, count(*) FILTER (WHERE provider='rer') relay,
      EXISTS(SELECT 1 FROM commerce_orders) OR EXISTS(SELECT 1 FROM source_records WHERE source_type='conversion-event') sales
    FROM recipient_steps WHERE revision_id=? AND channel='email' AND provider_accepted_at IS NOT NULL`).bind(revisionId).first<{ taken: number; relay: number; sales: number }>())!
  return { relay: taken ? relay > 0 : Boolean(companyMailRelay(work.services.lifecycleRuntime.platform.config)), sales: Boolean(sales) }
}

// History and detail both use transportTotals. Compare like with like only
// when this history page includes the same revision.
function differentOutcomes(history: Record<string, unknown>, detail: Record<string, unknown>) {
  return ['queued', 'skipped', 'cancellation_skips', 'handoff_unknown', 'accepted', 'accepted_handoff_unknown', 'unresolved',
    'delivered', 'delivered_without_recorded_acceptance', 'bounced', 'failed', 'outcome_unconfirmed']
    .some(key => history[key] !== detail[key])
}

/** The newest issues with their state and, once sent, the provider's counts. */
async function issues(work: NewsletterDesk, agentId: string, limit: number, offset: number, campaignId?: string, history?: ReturnType<typeof revisionHistory>) {
  const [collection, performance] = await Promise.all([
    work.services.campaignService.listCampaigns(),
    campaignPerformance(work.services.database, { channel: 'email' }),
  ])
  const results = new Map(performance.rows.filter(row => row.activeRevision).map(row => [row.campaignId, row]))
  const selected = campaignId === undefined ? collection.campaigns.slice(offset, offset + limit) : collection.campaigns.filter(row => row.id === campaignId)
  if (campaignId !== undefined && !selected.length) throw unknownCampaign()
  const issues = selected.map(campaign => ({
    campaign, result: campaign.state === 'draft' ? undefined : results.get(campaign.id),
  }))
  const coverage = await issueCoverage(work.services.database.$client, issues.flatMap(({ result }) => result ? [result.revisionId] : []))
  const [open, lateness, job] = await Promise.all([openWork(work.services.lifecycleRuntime.platform,
    selected.flatMap(campaign => campaign.state !== 'draft' && campaign.activeRevisionId ? [campaign.activeRevisionId] : [])),
  lateWork(work.services.lifecycleRuntime.platform, agentId, work.scheduledUrl), schedulerObservation(work.services.database.$client).read()])
  const page = await Promise.all(issues.map(async ({ campaign, result }) => {
    const waits = campaign.state !== 'draft' && campaign.activeRevisionId ? open.get(campaign.activeRevisionId) : undefined
    const late = waits && lateness.get(campaign.activeRevisionId!)
    // While the minute job stands still, no other sentence here tells the real reason why copies wait.
    const stands = waits?.copies_waiting ? standsStill(job) : ''
    // Read the detailed transport totals and their overlaps in one statement.
    const [detail, bounces, evidence, historyPage] = campaignId && result ? await Promise.all([
      issueResults(work.services.lifecycleRuntime.platform, result, performance.attributionPolicy),
      issueBounces(work.services.database.$client, result.campaignId, result.revisionId),
      evidenceFor(work, result.revisionId),
      history,
    ]) : []
    // The list, queue and detail are separate reads. An active lease is part of
    // handoff_unknown, but openWork separates it from the copies with lost replies.
    const saved = historyPage?.rows.find(row => row.revision_id === result?.revisionId)
    const changed = (result && campaign.activeRevisionId !== result.revisionId)
      || (detail && saved && (!saved.active || differentOutcomes(saved, detail)))
      || (detail && waits && (detail.queued !== waits.copies_waiting
        || detail.handoff_unknown !== waits.copies_leaving + waits.copies_unknown || detail.delivered !== result?.delivered))
    const active = waits?.rest_finished && campaign.state === 'dispatching'
    const confirmed = result && (result.delivered || waits?.rest_finished) && deliverySummary(result.delivered)
    const still_open = waits && { ...waits, ...(late ? { send_by_too_early: late } : {}), ...(stands ? { minute_job_last_ran: job.lastTickAt } : {}),
      says: changed
        ? 'The report sections disagree. Keep the review open. Reread this campaign now and match the same revision. If counts still disagree, tell the owner. A copy may have arrived. Do not resend.'
        : [late?.says, stands, active && 'This issue is still dispatching. Keep it open.', confirmed, waits.says].filter(Boolean).join(' ') }
    return {
      campaign_id: campaign.id, name: campaign.name, state: campaign.state, updated_at: campaign.updatedAt,
      // A letter of a flow has no send time of its own: each reader has theirs.
      ...(campaign.flow ? { flow: campaign.flow, goes_to: flowAudience[campaign.flow] } : { planned_at: campaign.plannedAt, next_send_at: campaign.nextScheduledAt }),
      last_outcome_at: campaign.lastOutcomeAt,
      ...(campaign.state === 'draft' ? { review_url: work.reviewUrl(campaign.id) } : {}),
      ...(still_open ? { still_open } : {}),
      ...(result ? { results: {
        ...coverage(result), recipients: result.recipients, delivered: result.delivered, unique_clicks: result.uniqueClicks,
        unsubscribes: result.unsubscribes, complaints: result.complaints, ...(result.openRateEstimate === undefined ? {} : { open_rate_estimate: result.openRateEstimate }),
        ...detail,
        ...(campaignId ? { cannot_say: cannotSay(evidence!, coverage(result).click_coverage) } : {}),
        ...(bounces?.length ? { bounces_by_domain: bounces } : {}),
        // Addresses stay with the owner. This page names each affected reader to signed-in staff.
        ...(detail && (detail.handoff_unknown || detail.outcome_unconfirmed) ? { uncertain_readers_url: work.issueUrl(campaign.id) } : {}),
        ...(coverage(result).expired_unsent ? { unsent_readers_url: work.unsentUrl(campaign.id) } : {}),
      } } : {}),
    }
  }))
  return { issues: page, issue_total: collection.campaigns.length,
    next_offset: !campaignId && offset + page.length < collection.campaigns.length ? offset + page.length : null }
}

/** The newsletter's standing for a weekly read: the list and how past issues did, in counts only. */
export function newsletterReport(desk: () => NewsletterDesk) {
  return defineTool({
    name: 'mango.newsletter.report',
    title: 'Read the list and past issues',
    description: 'Read how the newsletter stands: email contacts by status (subscribed, unsubscribed, suppressed and the rest), the last 30 days\' subscribers in and out by source, and with from or to the same counts for exactly that window in list.window, '
      + 'and the newest issues. Pass campaign_id after mango.issues.schedule or mango.issues.delegate for the active revision and counts queued, held, skipped (including cancellation_skips), uncertain, accepted, failed and delivered. '
      + 'Match results.revision_id to the approval. still_open.rest_finished describes the queue. A dispatching issue remains open. A null look_again_at ends timed polling only. Follow unknown_can_change and revisit the same revision on new evidence. Check failure_reasons, skip_reasons and still_open.outcomes_complete. Reconcile uncertainty with the owner and never resend. still_open.send_by_too_early says that waiting copies cannot all leave in time, how many would miss it, and how to ask for more time. bounces_by_domain says at which mail domains copies bounced and why. '
      + 'revision_history shows retained email revisions including older attempts and outcomes. Pass history_only with campaign_id for just these counts. Page with before_version from next_before_version until null. '
      + 'Check review_mode and review_state at /agents. subject_test separates zero-based sample variants from the remainder, with waiting_for_winner and the frozen decision and counts at cutoff. '
      + 'With campaign_id, results.cannot_say names each 0 that was never measured. Say those to the owner as unknown. '
      + 'signup_cohorts groups confirmed readers and subsequent human clickers by signup source, list and confirmation evidence across all issues. Pass a row’s non-null audience_id to mango.audiences.list for an eligibility preview or mango.issues.draft for just that cohort through the reported cutoff. '
      + 'Pass imported_only for emails an earlier tool sent before a move, with that tool’s own figures; add search until one email matches to read its message. '
      + 'Counts only: no subscriber address or name is returned. Opens are an estimate and only appear when the owner turned open tracking on.',
    scope: 'reports:read',
    readOnly: true,
    untrusted: true,
    classes: ['standard'],
    clauses: ['CONT-002', 'RESULT-001', 'REPORT-002', 'SURFACE-007'],
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'For list.window and signup cohorts. Inclusive UTC date or instant ending in Z. Defaults to 30 days before to.' },
        to: { type: 'string', description: 'For list.window and signup cohorts. Exclusive UTC date or instant ending in Z. Defaults to now. Later clicks count through as_of.' },
        list: { type: 'string', minLength: 1, maxLength: 160, description: 'Limit signup cohorts to one consent category, such as newsletter.' },
        campaign_id: { type: 'string', minLength: 1, maxLength: 200, description: 'Return this issue’s revision_id, saved signup_cohort, distinct accepted_recipients, acceptance, outstanding outcomes, bounces, repeated clicks and goal coverage by authored link position. Use its audience_id with mango.audiences.list for current eligibility.' },
        history_only: { type: 'boolean', description: 'With campaign_id, return only revision_history. No list, signup cohorts or audience details.' },
        revision_limit: { type: 'integer', minimum: 1, maximum: 10, description: 'Email revisions per campaign_id page. Defaults to 5.' },
        before_version: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Exclusive. Pass revision_history.next_before_version with the same campaign_id for older revisions.' },
        imported_only: { type: 'boolean', description: 'Return only emails sent by an earlier tool and imported here, newest import first. Page with limit and offset.' },
        search: { type: 'string', minLength: 1, maxLength: 120, description: 'With imported_only, match the title or subject, such as last year’s gift guide. When exactly one email matches, body_html returns its message to read or reuse.' },
        offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Pass next_offset for older issues. issue_total counts all campaigns. Ignored with campaign_id.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many of the newest issues to return; 10 when left out.' } },
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    // The approval history can outlive access to the list and its report.
    summary: args => ({ items: [args.imported_only ? 'Read imported email history' : args.history_only ? 'Read newsletter revision history'
      : args.campaign_id ? 'Read an issue report' : 'Read newsletter performance and signup cohorts'] }),
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    async run(args, ctx) {
      const work = desk()
      const campaignId = typeof args.campaign_id === 'string' ? args.campaign_id : undefined
      if (!campaignId && (args.history_only || args.revision_limit !== undefined || args.before_version !== undefined)) {
        throw new ToolRefusal('invalid_arguments', 'Pass campaign_id to read revision history.')
      }
      if (args.search !== undefined && !args.imported_only) throw new ToolRefusal('invalid_arguments', 'Pass search together with imported_only.', { field: 'search' })
      if (args.imported_only) {
        if (campaignId) throw new ToolRefusal('invalid_arguments', 'Imported emails have no Mango campaign_id. Leave campaign_id out.', { field: 'campaign_id' })
        return { result: await importedIssues(work.services.database.$client, typeof args.search === 'string' ? args.search : undefined,
          typeof args.limit === 'number' ? args.limit : 10, typeof args.offset === 'number' ? args.offset : 0) }
      }
      const history = campaignId ? revisionHistory(work.services.database, campaignId,
        typeof args.revision_limit === 'number' ? args.revision_limit : 5,
        typeof args.before_version === 'number' ? args.before_version : null) : undefined
      if (args.history_only) return { result: { revision_history: await history } }
      const [list, recent, cohorts, revisions] = await Promise.all([
        listStanding(work, args),
        issues(work, ctx.agent.id, typeof args.limit === 'number' ? args.limit : 10, typeof args.offset === 'number' ? args.offset : 0, campaignId, history),
        signupCohorts(work.services.database.$client, args, Date.now()),
        history,
      ])
      const note = 'Match campaign_id and results.revision_id to the approval. If counts disagree, reread that revision before reporting totals. rest_finished describes the queue. Check state separately. A null look_again_at ends timed polling only. Follow unknown_can_change. '
        + 'Signups whose confirmation email failed or whose outcome is unknown are counted in mango.forms.report. recipients counts email steps. held counts queued steps awaiting authority, paused or with a recorded problem. cancellation_skips is the subset of skipped stopped by cancellation. '
        + 'accepted counts recorded acceptances and accepted_recipients counts their distinct readers. A null reader count means unknown, including when an older deletion lost the link between accepted steps. A SendGrid 202 without a message ID counts in both accepted and handoff_unknown (accepted_handoff_unknown). '
        + 'Signed delivery can arrive before processed (delivered_without_recorded_acceptance). Only delivered confirms delivery. Unsubscribes and complaints can overlap it. '
        + 'still_open.outcome_gaps counts email copies whose recorded provider outcomes disagree with their attempt counts. An explicit unknown counts as a record but proves neither delivery nor refusal. outcomes_complete also requires the full approved audience for each email step. Queue completion does not establish delivery. '
        + 'failure_reasons breaks down failed. outcome_unconfirmed is already included in failed and its reasons. An expired lookup proves neither delivery nor refusal. Zero accepted or no_acceptance means no acceptance recorded. Never infer resend safety. Reconcile uncertain handoffs with the owner. '
        + 'unsent_readers_url names the readers whose copy was never sent because the send-by time came first. Give it to the owner; no address is returned here. '
        + 'handoff_unknown and outcome_unconfirmed readers may have received the copy. It is never sent again. It counts as received for the mailing limit, then stops holding later issues. uncertain_readers_url names them for the owner. Preview current eligibility separately with mango.audiences.list. '
        + 'Use mango.issues.eligibility with reports:eligibility and both IDs for first checks. Pass campaign_id for tracked clicks and goal attribution by link position. Shared destinations combine positions. '
        + 'click_rate divides unique clicked steps by recipient steps. With click_coverage erased it leaves out erased_recipients, whose clicks are gone, and covers only the rest. It is null without full evidence for them.'
      return { result: { list, ...recent, signup_cohorts: cohorts, ...(revisions ? { revision_history: revisions } : {}), note } }
    },
  })
}
