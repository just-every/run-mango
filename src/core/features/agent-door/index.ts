import { withErasureWriteFence } from '../audience/erasure/write-fence'
import { pendingErasure } from '../audience/erasure/maintenance'
import { welcomeDraft, welcomePreview, flowReport } from './welcome-tools'
import { welcomeActivate, welcomePause } from './welcome-live'
import { flowOptions } from './customer-flows'
import { customerReasons } from '../flows/customer-reasons'
import { welcomeSettings } from '../flows/welcome-settings'
import branding from '@/branding.json' with { type: 'json' }
import type { AppBindings, Platform } from '@/core/shared/platform'
import { createAppServices } from '@/core/app/app'
import { campaignSchedulingSettings } from '../auth/campaign-approval-policy'
import { effectiveRole } from '@/core/features/auth/product-roles'
import { createBusinessSettings } from '../../../vendor/base/business-settings/index.ts'
import { CORE_CAPABILITIES, ToolRefusal, createAgentDoor, isAgentDoorPath, operatorAuthPeople, type AgentDoorOptions, type Trust } from '../../../vendor/base/agent-door/index.ts'
import { approvalPicture, withApprovalDetail } from './approval-page'
import { setupStatus } from './setup-status.ts'
import { heldLandingPages } from '../audience/landing-pages/repository'
import { mailReadiness } from './mail-readiness'
import { heldAnswers, withHeldNote, type HeldNote } from './sender-check'
import { newsletterDesk, type NewsletterDesk } from './newsletter-desk.ts'
import { newsletterTimeZone } from '../settings/newsletter-time-zone'
import { newsletterZoneChange, zoneAnswer } from './time-zone'
import { loadSignupSettings } from '../audience/signup-settings'
import { newsletterLinks } from './newsletter-links'
import { signupFormChange, websiteForm } from './signup-form'
import { issueDraft } from './issue-draft.ts'
import { discardAnswers, issueDiscard } from './issue-discard.ts'
import { issueEligibility, signupReport } from './newsletter-evidence.ts'
import { issueComparison } from './issue-comparison'
import { issueCancel } from './issue-cancel.ts'
import { issueSchedule } from './issue-schedule.ts'
import { issueReview } from './issue-review.ts'
import { newsletterReport } from './newsletter-report.ts'
import { manageSegment, segmentPreview } from './segments'
import { contactTags } from './contact-tags'
import { subscriberEvidence } from './subscriber-preference'
import { withApprovedRead, type Release } from './approved-read'
import { subscriberOptOut } from './subscriber-opt-out'
import { readerDepartures } from './reader-departures'
import { readerStatus, readerStops } from './reader-status'
import { companyStops } from './company-stops'
import { STOP_ROUND } from '../company-stops/company-stops'
import { companyMailRelay } from '../company-mail/connection'
import { readerMove, readerPreferences, readerSignup, readerStopAll } from './reader-requests'
import { formDraft } from './form-draft'
import { formReview } from './form-review'
import { formPublish, formUnpublish } from './form-publish'
import { formMeasure } from './form-measure'
import { issueAudiences } from './issue-audiences.ts'
import { switchOnLoad, switchOnRead, switchOnRecord } from './switch-on'
import { outsideEvents } from './outside-events'
import { importAnswers, importApply, importPlan, importStatus } from './data-import'

const erasureAnswers = {
  erasure_in_progress: { message: 'Mango is deleting a contact right now, so this call did not run and nothing was changed.',
    next: 'Make the same call again in a few minutes with a new idempotency_key. If a reader asked to stop, that wish is not recorded yet.' },
}

/** What a company's agent reads first: what Mango is for, the routine work it does here, where that work waits, and the guide. */
const instructions = (origin: string) => `the company's email newsletter: its subscriber list, the issues it writes, and how they did. On a new installation start with mango.setup.status (setup:read). It names what mail still needs, the newsletter time zone that send_at is read in, and what to ask the owner for. Set that zone with mango.settings.time_zone (settings:write). To put a sign-up form on the company’s website, paste the embed_code from its website_form and allow that site with mango.settings.signup_form (settings:write). Its mail.sender_check gives the exact moment the owner’s sender check ends, if there is one. After that Mango sends no newsletter until an owner renews it, so ask before planning past it. To move a list here from Mailchimp, Kit (ConvertKit) or another tool, follow ${origin}/docs/moving-in before anything else: it lists the files to ask for, what the owner must do and when the old tool can stop. For an import use the owner's standalone Look and work access or Business data:import and subscribers:read. Call mango.data.import_plan with the files, pass owner_questions.answer_at to the owner and wait. Only the owner can answer in Mango. Call mango.data.import_plan again with that plan_id and a fresh idempotency_key, compare counts with the owner, then use mango.data.import_apply and mango.data.import_status. For a new newsletter page use mango.forms.draft, mango.forms.review and mango.forms.publish. Verify the public URL, count confirmations with mango.forms.measure and remove with mango.forms.unpublish. Start with mango.forms.report for hosted and embedded signup counts. For one known subscriber use mango.subscribers.preference with preferences:read and the owner-supplied list_ref and subscriber_ref. For one known /subscribe formReceipt and its embedded flag use mango.subscribers.trace with separate confirmations:trace delegation. For an owner-selected signup handoff use mango.subscribers.confirmation with confirmations:read and a separate owner confirmation-reference pair. For recorded welcome steps use mango.subscribers.welcome with welcome:read, the owner’s welcome_ref and the reader’s original one-based position. Use the same delegation for later checks. Never pass an address to these reads. Missing evidence stays unknown. These tools never name a reader. When a reader asks to stop getting email, use mango.subscribers.unsubscribe with preferences:write, their address and how they asked. It only takes people off. For any other letter from a reader, use the address you already hold: mango.subscribers.status answers why an issue came or did not, mango.subscribers.stop_all records “never write to me again”, mango.subscribers.stops checks addresses you hold for such a wish, mango.subscribers.left lists who has left since a moment and how, mango.subscribers.signup starts a sign-up, mango.subscribers.move_address changes their address and mango.subscribers.set_preferences sets topics, pace or a pause. status, stops and left need subscribers:read, the others subscribers:write. With subscribers:write alone their answers are the same for every address and do not say what was done. If your tools/list lacks them, ask the owner: they grant both in a fresh access request (rer business call app.access). To see who clicked an issue, tag people already in a deal, or carry opt-outs to and from a CRM, use the scoped integration credential the owner issues in Settings, following ${origin}/docs/integrations#work-beside-a-crm. Routine work: read how the list and past issues did (mango.newsletter.report), find the audience and how many confirmed opt-ins each list gained over a UTC window (mango.audiences.list), or pass a signup_cohorts row’s audience_id from the report to mango.audiences.list to preview just that cohort, then draft this week's issue from what the company shipped (mango.issues.draft with a subject, HTML body and audience_id). For dynamic rules, use mango.segments.preview (segments:read) and mango.segments.manage (segments:write). To add tags to people already in Mango or take tags off, use mango.contacts.tag with contacts:tag and an audience_id, or with subscribers:read as well and the addresses you hold. A tag is never consent. For another agent’s segment, preview a proposal and give its decision ID to the sponsoring owner. Include the Settings handover_id in preview, edit and draft with the same consent and segments:read. Copy segment_id as audience_id and revision as segment_revision to draft. Editing a segment never retargets an existing draft. Read back the issue, audience counts and blockers (mango.issues.review). Discard an unscheduled draft that should not go out with mango.issues.discard. A draft alone never sends. For one ready email with an explicit audience and send_at, use mango.issues.schedule with campaigns:send and the exact review fields. For saved subject tests or retrospective review, the owner enables delegation in Settings and grants campaigns:delegate for mango.issues.delegate. Copy delegation_id from review. For new confirmed subscribers use mango.flows.draft, mango.flows.preview, mango.flows.activate, mango.flows.report and mango.flows.pause. To write to a customer because of what they did (a trial, a completed job, a cancellation) or because a date came, start with mango.flows.options, then the same draft, preview, activate, report and pause tools. That rests on a reason the owner records on the Flows page, never on newsletter consent. Flow work needs its own flows scopes and owner limits. Check tools/list with your current grant. A native two-person approval requirement leaves scheduling with operators. Company policy can require review or approval at /agents, or refuse. After approval, collect the receipt with the same arguments and original key for a change or requestState for a read. Reports read current data. After a lost reply, keep the original key and arguments. Never repeat a change to learn its outcome. Check revision_history with mango.newsletter.report and campaign_id under existing access, or ask the owner to check /agents and the native record. Scheduling, acceptance and delivery are separate. Use mango.issues.eligibility with reports:eligibility and both IDs for first checks. Use mango.issues.compare with separate reports:comparison for frozen groups, attempts and acceptance on exact revisions in one ordered snapshot. Check tools/list for the batch limit. Stop remaining work on your own schedule with mango.issues.cancel and campaigns:cancel before drafting a correction. The owner controls the Decision Desk, sender, postal address and mail provider. Results include counts. Three tools give addresses, only of people who left, so mail to them stops in your other tools too: mango.stops.read and mango.stops.take for those who said stop, and mango.subscribers.left for everybody Mango no longer writes to, failed mail included. No other answer holds one. With subscribers:read an answer does tell you whether an address you already hold is on the list, so ask only about people who wrote to you or whom you are about to write to. Guide: ${origin}/docs/agents. Before sending is turned on, record what you would have sent with mango.switchon.record, load what scripts sent with mango.switchon.load and read both sides with mango.switchon.read. It answers what would have happened in a past period if Mango had done this. The owner reads them at ${origin}/app/switch-on. Its tools are for the marketing specialist. To hear what readers did, read mango.outside.list (events:read) with since: sign-ups, stops and choices by id and time, each with the read that shows it. With a key the owner made at ${origin}/agents/keys (it starts with rerk_), tools/list shows all you can do. Sending an issue, publishing a page, live flows, tags and saved segments need a Mango connected to the owner’s Business. Prepare the work and leave those steps to the owner in Mango.`

export async function agentResponse(request: Request, bindings: AppBindings, platform: Platform): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  // The door names its own paths. The rest are the Business settings this function also answers.
  if (!isAgentDoorPath(pathname) && !/^\/(?:api\/rer\/|rer-business(?:-logo|\.css)$)/.test(pathname)) return null
  const env = bindings
  if (env.MANGO_RESTORE_MODE === '1') return Response.json({ error: 'restore_in_progress' }, { status: 503 })
  const origin = platform.config.local ? new URL(request.url).origin : platform.config.publicBaseUrl.origin
  const ownerEmail = platform.config.initialOperatorEmails[0]
  const trust: Trust | null = platform.businessTrust?.(origin) ?? null
  const settings = createBusinessSettings({
    db: env.DB, business: { settings: 1, values: ['display_name'] },
    trust: trust && { v: 1, issuer: trust.issuer, subject: trust.installationId, audience: origin, email: ownerEmail, keys: trust.publicKeys },
  })
  const businessResponse = await settings.handle(request)
  if (businessResponse) return businessResponse

  // Business setup is delegated by the installation owner. Native staff and
  // service credentials keep their existing routes and permissions.
  const native = operatorAuthPeople({ db: env.DB, async session(request) {
    const operator = await createAppServices(platform).authService.authenticate(request)
    return operator?.role === 'owner' ? { operator: { ...operator, status: 'active' } } : null
  },
  // Without a Business nothing can prove more than the owner's session, so a copy on its own leaves this out.
  ...(trust ? { provesPerson: (request: Request) => createAppServices(platform).authService.provesPerson(request) } : {}) })
  const owner = async (person: Awaited<ReturnType<typeof native.person>>) => {
    if (!person?.active || person.role !== 'owner') return null
    // The signed owner claim sets the product owner before any browser session
    // projects the operator profile. Apply Mango's current role rule directly.
    const authority = await env.DB.prepare(`SELECT ${effectiveRole} AS role FROM oa_operators n
      LEFT JOIN operator_product_roles r ON r.operator_id=n.id
      WHERE n.id=? AND n.role='owner' AND n.status='active'`).bind(person.id).first<{ role: string }>()
    return authority?.role === 'owner' ? person : null
  }
  // Tool descriptions and answers name the zone, so each request reads the current one.
  const [zone, signup] = await Promise.all([newsletterTimeZone(env.DB), loadSignupSettings(platform)])
  let pendingRead: { scope: string; current: () => Promise<boolean> } | undefined
  const retain = (scope: string, current: () => Promise<boolean>) => { pendingRead = { scope, current } }
  // What an approved read found. Request-local, and never in the door's records.
  let evidence: Record<string, unknown> | undefined
  const release: Release = value => { evidence = value }
  // What the sender check means for a call that waits for a person. Request-local, set while the call is classified.
  let held: string | undefined
  const hold: HeldNote = note => { held = note }
  let desk: NewsletterDesk | undefined
  const work = () => desk ??= newsletterDesk(platform, { options, tools: options.tools, now: Date.now })
  const options: AgentDoorOptions = {
    seed: 'mango', name: branding.name, specialist: 'marketing', instructions: `${instructions(origin)} ${STOP_ROUND('mango', Boolean(companyMailRelay(platform.config)))}`, db: platform.database.$client, origin, trust,
    capabilities: CORE_CAPABILITIES,
    tools: [
      setupStatus(saved => mailReadiness(platform, saved), zoneAnswer(zone), () => heldLandingPages(platform.database.$client, platform.agentInstallation),
        () => websiteForm(platform, origin, signup), () => newsletterLinks(platform, signup.embedOrigins)), newsletterZoneChange(zone), signupFormChange(platform, origin, signup), newsletterReport(work), issueAudiences(work), segmentPreview(platform, work), manageSegment(platform), contactTags(platform),
      issueDraft(work, zone.timeZone), issueReview(work), issueSchedule(work, hold, zone.timeZone), issueSchedule(work, hold, zone.timeZone, true), issueCancel(work),
      issueEligibility(work), issueComparison(work, retain, release), signupReport, issueDiscard,
      subscriberEvidence(work, platform.agentInstallation, 'preference', retain, release),
      subscriberEvidence(work, platform.agentInstallation, 'confirmation', retain, release),
      subscriberEvidence(work, platform.agentInstallation, 'welcome', retain, release),
      subscriberEvidence(work, platform.agentInstallation, 'trace', retain, release),
      subscriberOptOut(work),
      readerStatus(work, platform), readerStops(work, platform), readerDepartures(platform), readerStopAll(work, platform), readerSignup(work, platform), readerMove(work, platform), readerPreferences(work, platform),
      ...companyStops(platform),
      formDraft(platform), formReview(platform), formPublish(platform, work), formMeasure, formUnpublish(platform),
      flowOptions(platform), welcomeDraft(() => platform), welcomePreview(work), welcomeActivate(work, hold), flowReport(work), welcomePause(work),
      outsideEvents(platform),
      switchOnRecord(work), switchOnLoad(work), switchOnRead(work),
      importPlan(platform), importApply(platform), importStatus(platform),
    ].map(tool => tool.readOnly ? tool : {
      ...tool,
      // A deletion refuses every write. Say so before the tool starts, or the caller only learns that the effect is unknown.
      async run(args, ctx) {
        if (await pendingErasure(ctx.db)) throw new ToolRefusal('erasure_in_progress', erasureAnswers.erasure_in_progress.message)
        return withErasureWriteFence(ctx.db, () => tool.run(args, ctx))
      },
    }),
    // The door already checked the live owner, effective scopes and policy classes.
    // A particular draft, recipient set and decision still need native validation.
    // Request-local only. A stale native snapshot removes just this read scope.
    async currentScopes({ scopes }) {
      return pendingRead && !await pendingRead.current() ? scopes.filter(scope => scope !== pendingRead?.scope) : scopes
    },
    async filterTools(_caller, names) {
      const schedule = 'mango.issues.schedule', delegate = 'mango.issues.delegate'
      const activate = 'mango.flows.activate'
      if (!names.includes(schedule) && !names.includes(delegate) && !names.includes(activate)) return names
      const canActivate = names.includes(activate) && (!!(await welcomeSettings(platform)).limits
        || (await customerReasons(platform)).some(reason => reason.state === 'usable'))
      const { enabled: separateApproval, delegation } = await campaignSchedulingSettings(env.DB)
      return names.filter(name => {
        if (name === activate) return !separateApproval && canActivate
        if (name === schedule) return !separateApproval
        if (name === delegate) return !separateApproval && (delegation.subjectTests || delegation.retrospective)
        return true
      })
    },
    // What an owner's own agent may do with a key from /agents/keys, without a Business. Only scopes whose tools all work
    // on an installation of its own. Sending, publishing, live flows, tags and saved segments check a Business's
    // decision in their own writes, so a key does not offer them.
    ownKeys: {
      look: ['setup:read', 'reports:read', 'reports:eligibility', 'reports:comparison', 'campaigns:read', 'segments:read', 'forms:read', 'flows:read', 'subscribers:read', 'events:read', 'stops:read'],
      work: ['campaigns:write', 'settings:write', 'subscribers:write', 'preferences:write', 'stops:write'],
    },
    notTools: [{ clauses: ['MAIL-001'], reason: 'installation' }],
    // An audience export travels whole in one call.
    limits: { maxBodyBytes: 4_000_000 },
    answers: { ...erasureAnswers, ...discardAnswers, ...importAnswers, ...heldAnswers(() => held) },
    people: {
      ...native,
      // Mango's own role lives beside the native one and does not raise its version.
      async accessVersion(id) {
        const version = await native.accessVersion!(id)
        if (version === null) return null
        const role = await env.DB.prepare('SELECT role,updated_at FROM operator_product_roles WHERE operator_id=?').bind(id).first<{ role: string; updated_at: number }>()
        return role ? `${version}:${role.role}:${role.updated_at}` : version
      },
      async person(id) { return owner(await native.person(id)) },
      async sponsor(claims) { return owner(await native.sponsor(claims)) },
      async session(request) { return owner(await native.session(request)) },
    },
  }
  const shown = await approvalPicture(request, platform, async () => owner(await native.session(request)))
  if (shown) return shown
  const response = await createAgentDoor(options).handle(request)
  return response && withApprovalDetail(request, await withHeldNote(await withApprovedRead(response, evidence), held), platform)
}
