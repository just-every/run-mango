import type { NewsletterDesk } from './newsletter-desk.ts'
import { nativeBatch } from './native-batch'
import { draftAudience, audienceIdentity } from './issue-audiences.ts'
import { signupRules, signupSelection } from './signup-audience.ts'
import { defineTool, ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { evaluateAudience } from '../lifecycle/evaluate-audience'
import { installationDormancyPolicy } from '../audience/dormancy-policy'
import { outsideLoad, removeLoad } from '../switch-on/loads'
import { instant, maxOutsideRows, OutsideFileRefused, readOutsideRows } from '../switch-on/outside-rows'
import { firstConfirmations, removeProposal, saveNeeds, saveProposal, type Proposal } from '../switch-on/proposals'
import { besideDay, switchOnReport } from '../switch-on/report'
import { oldestDays, replay } from './switch-on-replay'

const refused = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })
const standard = () => [{ class: 'standard' as const, facts: { measure: 1 } }]
const text = (maxLength: number, description: string) => ({ type: 'string', minLength: 1, maxLength, description })
const iso = (at: number | null) => at === null ? null : new Date(at).toISOString()
function time(args: Record<string, unknown>, field: string) {
  const at = instant(args[field])
  if (typeof at === 'string') throw refused(field, `${at}. Pass an ISO time with its zone, such as 2026-12-14T09:00:00Z.`)
  return at
}

type Audience = { inclusionRuleJson: string; exclusionRulesJson: string; messageCategory: string; name: string }

/** The people Mango's own approval check would allow today, apart from its 24-hour limit, with their addresses kept inside Mango. */
async function count(work: NewsletterDesk, audience: Audience, now: number) {
  const [sender, dormancy] = await Promise.all([work.loadSender(), installationDormancyPolicy(work.services.platform.database.$client)])
  const { parsedRules, audience: result, candidates } = await evaluateAudience(work.services.lifecycleRuntime, work.repository, {
    ...audience, senderName: sender.displayName, dormancyPolicyJson: JSON.stringify(dormancy), channels: ['email'], ignoreFrequency: true }, new Date(now))
  if (!parsedRules.ok) throw refused('audience_id', parsedRules.detail)
  if (result.status !== 'ok') throw refused('audience_id', `Mango cannot count this segment now: ${result.detail} Pass people with your own number instead.`)
  return candidates.map(candidate => candidate.channels.email!.destination)
}

async function proposal(work: NewsletterDesk, args: Record<string, unknown>, ctx: ToolContext): Promise<Proposal> {
  const now = ctx.now(), welcome = args.signed_up_from !== undefined || args.signed_up_to !== undefined
  if (welcome && args.send_at !== undefined) throw refused('send_at', 'Pass send_at for an issue, or signed_up_from and signed_up_to for welcome mail.')
  let { subject, words } = args as { subject?: string; words?: string }, audience: Audience | undefined, campaignId: string | null = null, draftTime: number | undefined
  if (args.campaign_id !== undefined) {
    const saved = await work.services.campaignService.campaignDetail(args.campaign_id as string, true)
    if (!saved?.revision) throw refused('campaign_id', 'No saved issue matches this campaign_id.')
    if (await ctx.db.prepare('SELECT 1 FROM customer_flow_nodes WHERE revision_id=?').bind(saved.revision.id).first())
      throw refused('campaign_id', 'This is a customer flow message, so Mango cannot count its people as an issue. Pass subject, words, send_at, audience and your own number in people.')
    const { revision } = saved, step = saved.steps.length === 1 ? saved.steps[0] : undefined
    campaignId = args.campaign_id as string
    subject ??= revision.emailSubject; words ??= revision.emailText; draftTime = step?.scheduledAt.getTime()
    const identity = await audienceIdentity(ctx.db, ctx.agent.id, revision.draftAudienceId, revision)
    audience = { inclusionRuleJson: revision.inclusionRuleJson, exclusionRulesJson: revision.exclusionRulesJson, messageCategory: revision.messageCategory, name: identity.name ?? 'The segment saved in the draft' }
  }
  const audienceId = args.audience_id as string | undefined ?? (welcome && !audience && args.people === undefined ? 'newsletter' : undefined)
  if (audienceId !== undefined) {
    const cohort = await signupSelection(ctx.db, { audience_id: audienceId })
    const rules = cohort ? signupRules(cohort) : await draftAudience(ctx.db, audienceId, ctx.agent.id)
    if (!rules) throw refused('audience_id', 'Choose an audience from mango.audiences.list.')
    const identity = cohort ? null : await audienceIdentity(ctx.db, ctx.agent.id, audienceId, rules)
    audience = { messageCategory: 'newsletter', ...rules, name: identity?.name ?? 'New signups' }
  }
  if (!subject?.trim()) throw refused('subject', 'Pass the subject, or campaign_id for a saved draft.')
  if (!words?.trim()) throw refused('words', 'Pass the words the email would have had, or campaign_id for a saved draft.')
  if (!audience && args.people === undefined) throw refused('audience_id', 'Pass audience_id so that Mango can count the people, or people with your own number.')
  const base = { ref: args.ref as string, subject, words, campaignId, note: args.note as string | undefined ?? '',
    audience: args.audience as string | undefined ?? audience?.name ?? 'Not named by the manager', stated: audience ? null : args.people as number }
  if (!welcome) {
    if (args.send_at === undefined && draftTime === undefined) throw refused('send_at', 'Pass when this would have gone out.')
    const at = args.send_at === undefined ? draftTime! : time(args, 'send_at')
    return { ...base, kind: 'issue', from: at, to: at, people: audience ? (await count(work, audience, now)).map(email => ({ email, at })) : null }
  }
  const from = time(args, 'signed_up_from'), to = time(args, 'signed_up_to'), delay = (args.delay_hours as number | undefined ?? 0) * 3_600_000
  if (from >= to) throw refused('signed_up_from', 'signed_up_from must be earlier than signed_up_to.')
  const span = { ...base, kind: 'welcome' as const, from: from + delay, to: to + delay }
  if (!audience) return { ...span, people: null }
  const allowed = new Set(await count(work, audience, now))
  return { ...span, people: (await firstConfirmations(ctx.db, from, to)).filter(row => allowed.has(row.email)).map(row => ({ email: row.email, at: row.at + delay })) }
}

export const switchOnRecord = (desk: () => NewsletterDesk) => defineTool({
  name: 'mango.switchon.record',
  title: 'Record what you would have sent',
  description: 'For the owner’s “Before you switch on” page. Record one issue or run of welcome mail you would have sent, under your own ref. Recording the same ref again replaces it, and remove takes it away. '
    + 'It sends nothing, enrols nobody and works with sending off. For an issue pass send_at. For welcome mail pass signed_up_from, signed_up_to and delay_hours, and Mango finds who first confirmed then. '
    + 'Give the segment by audience_id so that Mango counts the people as its approval check would today, apart from its 24-hour frequency limit, or pass campaign_id to use a saved draft. '
    + 'Without a segment Mango knows, pass people, and overlap with other mail stays unknown. For a customer flow, record each day’s run of each message under its own ref with send_at, audience and people from who.first_messages_by_day in mango.flows.preview, or its later messages by your own count. needs_from_owner replaces your whole list of what you need from the owner, and can be sent alone.',
  scope: 'campaigns:write', readOnly: false, classes: ['standard'], clauses: ['CAMP-002', 'SURFACE-002'],
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      ref: text(120, 'Your own name for this message, such as issue-2026-12-14.'),
      send_at: text(40, 'When the issue would have gone out: an ISO time with its zone.'),
      signed_up_from: text(40, 'Welcome mail: start of the signups it covers, inclusive.'),
      signed_up_to: text(40, 'Welcome mail: end of the signups it covers, exclusive.'),
      delay_hours: { type: 'integer', minimum: 0, maximum: 2160, description: 'Welcome mail: hours after each person confirmed.' },
      subject: text(250, 'The subject line.'),
      words: text(50000, 'The email as plain text. Needed unless campaign_id gives it. If it was never written, say in a line what it would have been about.'),
      campaign_id: text(200, 'A saved issue whose subject, words, segment and time to use where you leave them out.'),
      audience_id: text(256, 'An id from mango.audiences.list. Welcome mail uses the newsletter list when left out.'),
      audience: text(200, 'The segment’s name as the owner should read it. Mango’s own name when left out.'),
      people: { type: 'integer', minimum: 0, maximum: 100000000, description: 'Your own count, only when Mango has no such segment.' },
      note: text(2000, 'Why you would send it, or what you would hold.'),
      needs_from_owner: { type: 'array', maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 500 }, description: 'Everything you now need from the owner before sending is turned on.' },
      remove: { type: 'boolean', description: 'Take the proposal with this ref off the page.' },
    },
  },
  outputSchema: { type: 'object' },
  classify: standard,
  summary: args => ({ items: [args.remove ? `Remove proposal ${args.ref}` : args.ref ? `Record what would have been sent: ${args.subject ?? args.ref}` : 'Record what the manager needs'] }),
  async run(args, ctx) {
    const { ref, remove, needs_from_owner, ...rest } = args, now = ctx.now()
    const needs = needs_from_owner ? [saveNeeds(ctx.db, ctx.agent, needs_from_owner as string[], now)] : []
    if (ref === undefined) {
      if (!needs.length || remove || Object.keys(rest).length) throw refused('ref', 'Pass a ref for a proposal, or needs_from_owner alone.')
      await nativeBatch(ctx)(needs)
      return { result: { recorded: true, needs_from_owner: needs_from_owner } }
    }
    if (remove) {
      if (Object.keys(rest).length) throw refused('remove', 'Pass only ref with remove.')
      const [gone] = await nativeBatch(ctx)([removeProposal(ctx.db, ctx.agent, ref as string), ...needs])
      return { result: { ref, removed: Boolean(gone!.meta.changes) } }
    }
    const work = desk(), entry = await proposal(work, args, ctx)
    await nativeBatch(ctx)([...saveProposal(ctx.db, ctx.agent, entry, now), ...needs])
    return { result: { recorded: true, ref, kind: entry.kind, would_send_from: iso(entry.from), would_send_to: iso(entry.to), people: entry.people?.length ?? entry.stated,
      counted_by: entry.people ? 'mango' : 'you', page: work.reviewUrl('').replace(/\/campaigns\/.*$/, '/switch-on'), sent: 0,
      note: 'Nothing was sent or scheduled. Read mango.switchon.read to see whether it collides with what went out or with your other proposals.' } }
  },
})

const rowsMax = 5000
export const switchOnLoad = (desk: () => NewsletterDesk) => defineTool({
  name: 'mango.switchon.load',
  title: 'Load what went out outside Mango',
  description: `Give the “Before you switch on” page what scripts or other tools sent, up to ${rowsMax} rows and 1 MB a call. Use one row per message to one person. Split a longer log by date, each call with its own from and to. Load one send bigger than a call in parts with the same from and to, fix any bad rows, and set complete on the last part only. `
    + 'It adds no contact, changes no consent and never enters Mango’s own sent counts. Addresses Mango does not hold are counted for the owner, not kept. Bad rows come back with their row numbers. '
    + 'Set complete only when these rows, with your earlier loads, are every message sent outside Mango between from and to, otherwise a missing collision stays unknown. The same copy loaded twice counts once. Pass remove_load_id alone to take back a load you made.',
  scope: 'campaigns:write', readOnly: false, classes: ['standard'], clauses: ['CAMP-002', 'SURFACE-002'],
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      source: text(120, 'The script or tool that sent these. Keep the same name on every load from it.'),
      from: text(40, 'Start of the time these rows cover, inclusive, with its zone.'),
      to: text(40, 'End of the time these rows cover, exclusive, with its zone. The next load can start here.'),
      complete: { type: 'boolean', description: 'True only if nothing else was sent outside Mango between from and to, apart from rows you already loaded.' },
      rows: { type: 'array', minItems: 1, maxItems: rowsMax, description: 'Rows are checked one by one. A bad address or time never stops the other rows, but a field not listed here refuses the whole call.', items: { type: 'object', additionalProperties: false, properties: {
        to: { type: 'string', maxLength: 1000, description: 'The recipient’s email address.' },
        sent_at: { type: 'string', maxLength: 100, description: 'When it was sent, with its zone.' },
        subject: { type: 'string', maxLength: 1000 },
        campaign: { type: 'string', maxLength: 1000, description: 'One name for all copies of a message. Needed when subjects are personal.' },
        status: { type: 'string', maxLength: 100, description: 'sent, delivered, bounced, failed or what the log says. Leave it out of every row if the log lists only sent mail.' },
        id: { type: 'string', maxLength: 1000, description: 'The message ID, if the log has one.' },
      } } },
      remove_load_id: text(40, 'A load_id from an earlier call.'),
    },
  },
  outputSchema: { type: 'object' },
  classify: standard,
  summary: args => ({ items: [args.remove_load_id ? `Remove load ${args.remove_load_id}` : `Load ${(args.rows as unknown[] | undefined)?.length ?? 0} past sends from ${args.source}`] }),
  async run(args, ctx) {
    if (args.remove_load_id !== undefined) {
      if (Object.keys(args).length > 1) throw refused('remove_load_id', 'Pass remove_load_id alone.')
      const [gone] = await nativeBatch(ctx)([removeLoad(ctx.db, args.remove_load_id as string, ctx.agent.id)])
      if (!gone!.meta.changes) throw refused('remove_load_id', 'You have no load with this ID. The owner can remove any load on the page.')
      return { result: { removed: true, load_id: args.remove_load_id } }
    }
    if (typeof args.source !== 'string') throw refused('source', 'Name the script or tool that sent these.')
    const rows = args.rows as Array<Record<string, unknown>> | undefined
    if (!rows) throw refused('rows', 'Pass the rows that were sent.')
    const now = ctx.now(), from = args.from === undefined ? null : time(args, 'from'), to = args.to === undefined ? null : Math.min(time(args, 'to'), now)
    if (from !== null && to !== null && from >= to) throw refused('from', 'from must be earlier than to.')
    if (args.complete === true && (from === null || to === null)) throw refused('complete', 'Pass from and to with complete.')
    let file
    try { file = readOutsideRows(rows, { now, firstRow: 1, hasStatus: rows.some(row => row.status !== undefined) }) }
    catch (error) { if (error instanceof OutsideFileRefused) throw refused('rows', error.message); throw error }
    const load = await outsideLoad(ctx.db, desk().services.platform.config.contactHashSalt, { source: args.source, fileName: '', loadedBy: 'agent:' + ctx.agent.id, from, to, complete: args.complete === true, file }, now)
    await nativeBatch(ctx)(load.statements)
    // How many addresses Mango holds would tell a caller whether a known address is one of them.
    const { not_in_mango: _owner, ...result } = load.result
    return { result: { ...result, complete: args.complete === true, owner_file_limit: maxOutsideRows } }
  },
})

type AgentCollision = NonNullable<Awaited<ReturnType<typeof switchOnReport>>['proposals'][number]['forAgent']>
const collision = ({ state, atMost, near, plan, reasons }: AgentCollision) => ({
  state, people_at_most: atMost, reasons,
  own_plan: plan.map(hit => ({ ref: hit.campaign, subject: hit.subject, would_send_from: iso(hit.first), people: hit.people })),
  with: near.map(row => ({ from: row.origin === 'mango' ? 'mango' : row.source, [row.origin === 'mango' ? 'campaign_id' : 'campaign']: row.campaign || null, subject: row.subject || null,
    first_sent_at: iso(row.first), last_sent_at: iso(row.last), sent: row.sent, result_unknown: row.unknown })),
})

/** The period the caller names. Without an end, messages recorded for later are listed too. */
function period(args: Record<string, unknown>, now: number): { from: number; to?: number } {
  if (args.from === undefined && args.to === undefined) return { from: now - (args.days as number | undefined ?? 30) * 86_400_000 }
  if (args.days !== undefined) throw refused('days', 'Pass days, or from and to.')
  if (args.from === undefined) throw refused('from', 'Pass from with to.')
  const from = time(args, 'from'), to = args.to === undefined ? now : time(args, 'to')
  if (from < now - oldestDays * 86_400_000) throw refused('from', `The comparison goes back ${oldestDays} days. Pass a later from.`)
  if (from >= Math.min(to, now)) throw refused('from', 'from must be in the past and earlier than to.')
  return to < now ? { from, to } : { from }
}

export const switchOnRead = (desk: () => NewsletterDesk) => defineTool({
  name: 'mango.switchon.read',
  title: 'Read the switch-on comparison: what would have happened if Mango had done this',
  description: 'Answers “What would have happened last month if Mango had done this?” for a period you name with from and to, or days. It changes nothing and reaches nobody. Tell the owner headline, then measures (old is what really went out, new is Mango, better is null unless the records show it), the worst examples, everything in not_compared, and url, where the owner sees every case. '
    + 'unknown is never zero and never clear. It holds only what you recorded with mango.switchon.record and loaded with mango.switchon.load (both need campaigns:write), so if headline says nothing is recorded, record first and read again. '
    + 'The rest reads back your proposals beside what went out: your scripts’ loaded messages, Mango’s own sends, and bad rows. near lists messages that went out within a day of each proposal. '
    + 'collision follows the owner’s page: another message to the same person within 24 hours, or with the same subject within 30 days. clear means nobody, on the page too. '
    + 'possible means the messages in collision.with went out in that time, to at most people_at_most of your people. The page alone says how many, because the number could show whether a known address is subscribed. '
    + 'overlap means two of your own proposals reach the same people, counted in own_plan. unknown is never zero: reasons say what is missing. customer_flows_not_compared counts saved customer flows whose messages from before they were turned on are not compared, so nothing near that time is clear. Move or drop a proposal by recording its ref again, then read again.',
  scope: 'campaigns:read', readOnly: true, untrusted: true, classes: ['standard'], clauses: ['CAMP-002', 'SURFACE-007'],
  inputSchema: { type: 'object', additionalProperties: false, properties: {
    from: text(40, `Start of the period, inclusive: an ISO time with its zone, up to ${oldestDays} days ago. Last month in Brisbane starts like 2026-11-01T00:00:00+10:00.`),
    to: text(40, 'End of the period, exclusive, with its zone. Now when left out.'),
    days: { type: 'integer', minimum: 1, maximum: oldestDays, description: 'How many days back, in place of from and to. 30 when left out.' },
  } },
  outputSchema: { type: 'object' },
  classify: standard,
  async run(args, ctx) {
    const now = ctx.now(), span = period(args, now), report = await switchOnReport(ctx.db, span, now, ctx.agent.id)
    const went = report.outside.map(row => ({ source: row.source, campaign: row.campaign || null, subject: row.subject || null, first_sent_at: iso(row.first), last_sent_at: iso(row.last), sent: row.sent, refused: row.refused, result_unknown: row.unknown }))
    const { outside, mango } = report.totals, mine = report.proposals.filter(row => row.agentId === ctx.agent.id)
    const proposed = { messages: mine.length, copies: mine.reduce((n, row) => n + (row.people ?? 0), 0), uncounted: mine.filter(row => row.people === null).length }
    return { result: {
      ...await replay(desk(), ctx, report, mine, span.to ?? now),
      as_of: iso(report.asOf), from: iso(report.from), totals: { proposed, outside, mango },
      proposals: mine.map(row => ({
        ref: row.ref, kind: row.kind, subject: row.subject, audience: row.audience, would_send_from: iso(row.from), would_send_to: iso(row.to), people: row.people, counted_by: row.counted ? 'mango' : 'you', note: row.note,
        collision: collision(row.forAgent!),
        outside_known: outside.loaded, near: went.filter((_, index) => besideDay(report.outside[index]!, row)) })),
      outside: went, mango: report.mango.map(row => ({ campaign_id: row.campaignId, subject: row.subject, first_sent_at: iso(row.first), sent: row.sent, result_unknown: row.unknown })),
      loads: report.loads.map(load => ({ load_id: load.id, source: load.source, from: iso(load.from), to: iso(load.to), complete: load.complete, rows_read: load.read, rows_kept: load.kept, rows_repeated: load.repeated, bad: load.bad, notes: load.notes })),
      customer_flows_not_compared: report.customerFlows,
      note: 'Read only. A proposal is never a send, and an empty near list is not proof that nothing went out. Only collision.state clear says nobody would have been written to twice.',
    } }
  },
})
