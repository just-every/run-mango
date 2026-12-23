import { marketingOccurrenceSql, unresolvedHandoff } from '../lifecycle/marketing-history'
import { marketingFrequencyWindowMs } from '../lifecycle/policies'
import { archivesWithCopies } from './loads'
import { pauseMs } from './outside-rows'

const day = 86_400_000
/** Two messages to one person inside Mango's own email frequency limit are a collision. */
const nearMs = marketingFrequencyWindowMs('email')
/** The same subject reaching one person twice is a collision even further apart. */
const sameSubjectMs = 30 * day

// The same copy can be in several loads, so it is counted once and removing one load never loses it.
// Two loads that disagree about one copy leave its result unknown. An undone archive import takes its copies with it.
const outside = (since: string) => `live AS (
    SELECT c.row_key,c.message_id,c.sent_at,c.outcome,c.address_id FROM switchon_copies c JOIN switchon_loads l ON l.id=c.load_id
      LEFT JOIN move_in_archives a ON a.id=l.archive_id
    WHERE c.sent_at>=${since} AND c.sent_at<?2 AND (l.archive_id IS NULL OR a.state='applied')),
  copies AS (SELECT min(message_id) message_id,min(sent_at) sent_at,max(address_id) address_id,
      CASE WHEN max(outcome='accepted') AND NOT max(outcome='rejected') THEN 'accepted'
        WHEN max(outcome='rejected') AND NOT max(outcome='accepted') THEN 'rejected' ELSE 'unknown' END outcome
    FROM live GROUP BY row_key),
  sent AS (SELECT c.*,m.campaign,m.subject,l.source FROM copies c JOIN switchon_messages m ON m.id=c.message_id JOIN switchon_loads l ON l.id=m.load_id)`
const ownTime = `COALESCE(${marketingOccurrenceSql},r.handoff_started_at,r.first_attempt_at,r.scheduled_at)`
// What the 24-hour limit counts, so a send it treats as unresolved is never left out of a comparison.
const ownWent = `(${marketingOccurrenceSql} IS NOT NULL OR (${unresolvedHandoff}))`
const ownOutcome = "CASE WHEN r.provider_accepted_at IS NOT NULL OR r.delivered_at IS NOT NULL THEN 'accepted' ELSE 'unknown' END"
// Everything that went out, from scripts and from Mango. A message shows once a day (UTC), and a send that crosses
// midnight shows once, unless it paused for an hour there or lasted a day or more.
const went = (since: string) => `${outside(since)},
  went AS (SELECT 'outside' origin,source,campaign,CASE WHEN campaign='' THEN subject ELSE '' END name,subject,sent_at at,outcome,address_id FROM sent
    UNION ALL SELECT 'mango','',r.campaign_id,'',v.email_subject,${ownTime},${ownOutcome},NULL
    FROM recipient_steps r JOIN campaign_revisions v ON v.id=r.revision_id
    WHERE r.channel='email' AND ${ownWent} AND ${ownTime}>=${since} AND ${ownTime}<?2),
  spans AS (SELECT origin,source,campaign,name,at/${day} day,min(at) first,max(at) last FROM went GROUP BY 1,2,3,4,5),
  paused AS (SELECT *,COALESCE(first-lag(last) OVER (PARTITION BY origin,source,campaign,name ORDER BY day)>=${pauseMs},1) pause FROM spans),
  runs AS (SELECT *,sum(pause) OVER (PARTITION BY origin,source,campaign,name ORDER BY day) run FROM paused),
  sends AS (SELECT origin,source,campaign,name,day,CASE WHEN max(last) OVER r-min(first) OVER r<${day} THEN min(day) OVER r ELSE day END start
    FROM runs WINDOW r AS (PARTITION BY origin,source,campaign,name,run))`
const sendOf = (row: string) => `sends d ON d.origin=${row}.origin AND d.source=${row}.source AND d.campaign=${row}.campaign AND d.name=${row}.name AND d.day=${row}.at/${day}`
const clash = (subject: string, at: string) => `(abs(${at}-w.would_at)<${nearMs} OR (${subject}<>'' AND lower(${subject})=lower(p.subject) AND abs(${at}-w.would_at)<${sameSubjectMs}))`
// A person can hold several addresses.
const hits = `hits AS MATERIALIZED (
    SELECT p.id proposal_id,a.contact_id person,s.outcome,'outside' origin,s.source,s.campaign,CASE WHEN s.campaign='' THEN s.subject ELSE '' END name,s.subject,s.sent_at at
    FROM switchon_proposals p JOIN switchon_people w ON w.proposal_id=p.id JOIN contact_email_addresses a ON a.id=w.address_id
      JOIN contact_email_addresses o ON o.contact_id=a.contact_id JOIN sent s ON s.address_id=o.id AND s.outcome<>'rejected'
    WHERE p.would_to>=?3 AND p.would_from<?4 AND ${clash('s.subject', 's.sent_at')}
    UNION ALL
    SELECT p.id,a.contact_id,${ownOutcome},'mango','',r.campaign_id,'',v.email_subject,${ownTime}
    FROM switchon_proposals p JOIN switchon_people w ON w.proposal_id=p.id JOIN contact_email_addresses a ON a.id=w.address_id
      JOIN recipient_steps r ON r.contact_id=a.contact_id AND r.channel='email' JOIN campaign_revisions v ON v.id=r.revision_id
    WHERE p.would_to>=?3 AND p.would_from<?4 AND r.campaign_id IS NOT p.campaign_id AND ${ownWent} AND ${clash('v.email_subject', ownTime)}
    UNION ALL
    SELECT p.id,a.contact_id,'accepted','plan','',q.ref,'',q.subject,x.would_at
    FROM switchon_proposals p JOIN switchon_people w ON w.proposal_id=p.id JOIN contact_email_addresses a ON a.id=w.address_id
      JOIN contact_email_addresses o ON o.contact_id=a.contact_id JOIN switchon_people x ON x.address_id=o.id AND x.proposal_id<>p.id
      JOIN switchon_proposals q ON q.id=x.proposal_id AND q.agent_id=p.agent_id
    WHERE p.would_to>=?3 AND p.would_from<?4 AND ${clash('q.subject', 'x.would_at')})`
const people = "count(DISTINCT person) FILTER(WHERE outcome='accepted') people,count(DISTINCT person) FILTER(WHERE outcome='unknown') possible"

type Hit = { level: 'message' | 'proposal' | 'plan' | 'all'; proposal_id: string; origin: 'outside' | 'mango' | 'plan'; source: string; campaign: string; subject: string; people: number; possible: number; first: number; last: number }
type Group = { origin: 'outside' | 'mango'; source: string; campaign: string; subject: string; first: number; last: number; sent: number; refused: number; unknown: number; notInMango: number }
type ProposalRow = { id: string; agentId: string; agent: string; ref: string; kind: 'issue' | 'welcome'; subject: string; words: string; audience: string; campaignId: string | null
  from: number; to: number; counted: number; stated: number | null; note: string; recordedAt: number; people: number; newest: number | null }
type LoadRow = { id: string; source: string; fileName: string; loadedBy: string; archiveId: string | null; from: number | null; to: number | null; complete: number
  read: number; kept: number; repeated: number; bad: number; notInMango: number; report: string; loadedAt: number; undone: number; erasedSince: number }

type Went = { origin: 'outside' | 'mango'; source: string; campaign: string; subject: string; first: number; last: number; sent: number; unknown: number }
const gap = 'The loads do not hold everything sent in the day either side of this.'
const joined = 'Someone in this segment was added to Mango after a load that covers this time. Load that time again, then remove the old load.'
const unclear = 'Some matching rows do not say whether the message was sent.'
const uncounted = 'Another message planned near this one has no people Mango could count.'
export const customers = 'A customer flow is saved. What it would have sent before it was turned on is not compared here.'
const messageKey = (row: { source: string; campaign: string; subject: string }) => JSON.stringify([row.source, row.campaign || row.subject])

/** Are all outside sends from `from` to `to` known? Only a load marked complete can say so. */
function covered(loads: LoadRow[], from: number, to: number, newest: number | null, asAgent = false) {
  let reached = from
  const spans = loads.filter(load => load.complete && load.from !== null && load.to !== null
    // A person added after the load was only counted as a stranger in it. One erased since and back again lost their link to it.
    // Whether a load held strangers would tell its agent who Mango holds, so the agent's answer allows for them in every load.
    && (!load.notInMango && !load.erasedSince && !asAgent || newest === null || load.loadedAt >= newest)).sort((a, b) => a.from! - b.from!)
  for (const load of spans) if (load.from! <= reached) reached = Math.max(reached, load.to!)
  return reached >= to
}

const proposalColumns = `p.id,p.agent_id agentId,p.agent_name agent,p.ref,p.kind,p.subject,p.words,p.audience,p.campaign_id campaignId,p.would_from "from",p.would_to "to",
  p.counted,p.stated_people stated,p.note,p.recorded_at recordedAt,count(DISTINCT a.contact_id) people,max((SELECT max(o.created_at) FROM contact_email_addresses o WHERE o.contact_id=a.contact_id)) newest`
const loadColumns = `l.id,l.source,l.file_name fileName,l.loaded_by loadedBy,l.archive_id archiveId,l.from_at "from",l.to_at "to",l.complete,l.rows_read read,l.rows_kept kept,
  l.rows_repeated repeated,l.rows_bad bad,l.not_in_mango notInMango,l.report_json report,l.loaded_at loadedAt,(l.archive_id IS NOT NULL AND a.state IS NOT 'applied') undone,
  EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE entity_type='contact' AND action='erased' AND occurred_at>=l.loaded_at) erasedSince`

/** Did this go out within a day of that proposal? */
export const besideDay = (went: { first: number; last: number }, proposal: { from: number; to: number }) =>
  went.last > proposal.from - nearMs && went.first < proposal.to + nearMs

/** Up to `to` when it is given. With an agent, each of its own proposals also carries what that agent may be told of its collisions. */
export async function switchOnReport(db: D1Database, { from, to }: { from: number; to?: number }, now: number, agentId?: string) {
  const until = to ?? Number.MAX_SAFE_INTEGER, end = Math.min(until, now + 1), span = [from, end]
  // A send before the period can still collide with a proposal that starts in it or runs into it.
  const since = `(SELECT min(would_from) FROM switchon_proposals WHERE would_to>=?3)-${sameSubjectMs}`
  const [flowRows, proposalRows, loadRows, needRows, groups, matched, around, reached] = await db.batch<Record<string, unknown>>([
    // Once a flow runs, what it sends is Mango's own. Nothing here holds what it would have sent before that.
    db.prepare(`SELECT w.started_at started FROM flow_draft_revisions f LEFT JOIN customer_flow_runs w ON w.revision_id=f.id
      WHERE json_type(f.graph_json,'$.customer')='object' AND w.state IS NOT 'retired' AND NOT EXISTS(SELECT 1 FROM welcome_edits WHERE previous_id=f.id)`),
    // Proposals either side of the period stay out of the answer, but one without counted people still makes its neighbours unknown.
    db.prepare(`SELECT ${proposalColumns} FROM switchon_proposals p LEFT JOIN switchon_people w ON w.proposal_id=p.id
      LEFT JOIN contact_email_addresses a ON a.id=w.address_id WHERE p.would_to>=? GROUP BY p.id ORDER BY p.would_from,p.id`).bind(from - sameSubjectMs),
    db.prepare(`SELECT ${loadColumns} FROM switchon_loads l LEFT JOIN move_in_archives a ON a.id=l.archive_id ORDER BY l.loaded_at DESC,l.id DESC`),
    db.prepare('SELECT agent_name agent,needs_json needs FROM switchon_needs ORDER BY recorded_at DESC'),
    db.prepare(`WITH ${went('?1')} SELECT g.origin,g.source,g.campaign,min(g.subject) subject,min(g.at) first,max(g.at) last,
      count(*) FILTER(WHERE g.outcome='accepted') sent,count(*) FILTER(WHERE g.outcome='rejected') refused,count(*) FILTER(WHERE g.outcome='unknown') unknown,
      count(*) FILTER(WHERE g.origin='outside' AND g.address_id IS NULL) notInMango FROM went g JOIN ${sendOf('g')}
      GROUP BY g.origin,g.source,g.campaign,g.name,d.start ORDER BY first`).bind(...span),
    // Distinct people per message, per proposal and overall, from one pass over the matches.
    db.prepare(`WITH ${went(since)},${hits}
      SELECT 'message' level,proposal_id,h.origin,h.source,h.campaign,min(subject) subject,${people},min(at) first,max(at) last FROM hits h LEFT JOIN ${sendOf('h')}
        GROUP BY proposal_id,h.origin,h.source,h.campaign,h.name,d.start
      UNION ALL SELECT 'proposal',proposal_id,NULL,NULL,NULL,NULL,${people},NULL,NULL FROM hits GROUP BY proposal_id
      UNION ALL SELECT 'plan',p.agent_id,NULL,NULL,NULL,NULL,${people},NULL,NULL FROM hits h JOIN switchon_proposals p ON p.id=h.proposal_id
        WHERE h.origin='plan' AND p.would_from<?2 GROUP BY p.agent_id
      UNION ALL SELECT 'all',NULL,NULL,NULL,NULL,NULL,${people},NULL,NULL FROM hits
      ORDER BY people DESC,first`).bind(from, now + 1, from, until),
    // Messages near a proposal, whoever they reached. An agent can load an address of its choice, so any answer that
    // depended on the people, even a rounded one, would tell it whether Mango holds that address.
    ...(agentId === undefined ? [] : [db.prepare(`WITH ${went(since)}
      SELECT p.id proposal_id,g.origin,g.source,g.campaign,min(g.subject) subject,min(g.at) first,max(g.at) last,
        count(*) FILTER(WHERE g.outcome='accepted') sent,count(*) FILTER(WHERE g.outcome='unknown') unknown
      FROM switchon_proposals p JOIN went g ON g.outcome<>'rejected' AND NOT (g.origin='mango' AND g.campaign IS p.campaign_id)
        AND (g.at>p.would_from-${nearMs} AND g.at<p.would_to+${nearMs}
          OR g.subject<>'' AND lower(g.subject)=lower(p.subject) AND g.at>p.would_from-${sameSubjectMs} AND g.at<p.would_to+${sameSubjectMs})
        JOIN ${sendOf('g')}
      WHERE p.would_to>=?3 AND p.agent_id=?4 GROUP BY p.id,g.origin,g.source,g.campaign,g.name,d.start ORDER BY first`).bind(from, now + 1, from, agentId),
    db.prepare(`SELECT count(DISTINCT a.contact_id) people FROM switchon_proposals p JOIN switchon_people w ON w.proposal_id=p.id
      JOIN contact_email_addresses a ON a.id=w.address_id WHERE p.agent_id=? AND p.would_to>=? AND p.would_from<?`).bind(agentId, from, end)]),
  ])
  const loads = loadRows!.results as LoadRow[], loaded = loads.filter(load => !load.undone)
  const hitRows = matched!.results as Hit[]
  const perProposal = new Map(hitRows.filter(row => row.level === 'proposal').map(row => [row.proposal_id, row]))
  const nearby = (around?.results ?? []) as Array<Went & { proposal_id: string }>
  const collided = new Map<string, Hit[]>()
  const planned = proposalRows!.results as ProposalRow[], flows = flowRows!.results as Array<{ started: number | null }>
  const proposals = planned.filter(row => row.to >= from && row.from < until).map(({ newest, counted, ...row }) => {
    const found = perProposal.get(row.id), span = [row.from - nearMs, row.to + nearMs] as const
    const within = (other: ProposalRow, ms: number) => other.from < row.to + ms && other.to > row.from - ms
    const unseen = [
      ...(planned.some(other => other.id !== row.id && other.agentId === row.agentId && !other.counted && other.stated !== 0
        && (within(other, nearMs) || other.subject.toLowerCase() === row.subject.toLowerCase() && within(other, sameSubjectMs))) ? [uncounted] : []),
      ...(flows.some(flow => flow.started === null || flow.started > span[0]) ? [customers] : []),
    ]
    const gaps = (asAgent: boolean) => [...outsideGaps(asAgent), ...unseen]
    const outsideGaps = (asAgent: boolean) => !counted ? ['Mango could not match people, because the manager gave no segment Mango can count.']
      : !loaded.length ? ['Nothing your scripts sent is loaded.']
      : !covered(loaded, ...span, null) ? [gap]
      : !covered(loaded, ...span, newest, asAgent) ? [joined]
      : !covered(loaded.filter(load => !load.bad), ...span, newest, asAgent) ? ['Some loaded rows could not be read.'] : []
    const reasons = gaps(false)
    if (found?.possible) reasons.push(unclear)
    const matches = hitRows.filter(hit => hit.level === 'message' && hit.proposal_id === row.id)
    for (const hit of matches) if (hit.people && hit.origin !== 'plan') {
      const key = messageKey(hit), hits = collided.get(key)
      if (hits) hits.push(hit); else collided.set(key, [hit])
    }
    const result = { ...row, people: counted ? row.people : row.stated, counted: Boolean(counted), collision: {
      state: found?.people ? 'overlap' as const : reasons.length ? 'unknown' as const : 'clear' as const,
      people: found?.people ?? 0, possible: found?.possible ?? 0, reasons,
      with: matches.map(({ proposal_id: _id, level: _level, ...hit }) => hit) } }
    return { ...result, forAgent: row.agentId === agentId
      ? agentCollision(result, gaps(true), nearby.filter(item => item.proposal_id === row.id), matches.filter(hit => hit.origin === 'plan')) : undefined }
  })
  const sends = (groups!.results as Group[]).map(row => ({ ...row, collides: (collided.get(messageKey(row)) ?? []).some(hit => hit.first <= row.last && hit.last >= row.first) }))
  const outsideSends = sends.filter(row => row.origin === 'outside')
  const mango = sends.filter(row => row.origin === 'mango').map(({ campaign, ...row }) => ({ ...row, campaignId: campaign }))
  const total = hitRows.find(row => row.level === 'all')!
  const unknown = proposals.some(row => row.collision.reasons.length > 0)
  const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((n, row) => n + pick(row), 0)
  const messages = (rows: Group[]) => new Set(rows.map(messageKey)).size
  return {
    from, asOf: now,
    totals: {
      proposed: { messages: proposals.length, copies: sum(proposals, row => row.people ?? 0), uncounted: proposals.filter(row => row.people === null).length },
      // A load for other dates says nothing about this period.
      outside: { loaded: outsideSends.length > 0 || loaded.some(load => load.complete && load.to !== null && load.to > from && load.from! < end),
        complete: covered(loaded.filter(load => !load.bad), from, Math.min(until, now), null), messages: messages(outsideSends), sent: sum(outsideSends, row => row.sent), refused: sum(outsideSends, row => row.refused), unknown: sum(outsideSends, row => row.unknown) },
      mango: { messages: new Set(mango.map(row => row.campaignId)).size, sent: sum(mango, row => row.sent), unknown: sum(mango, row => row.unknown) },
      collisions: { state: total.people ? 'overlap' as const : !proposals.length ? 'none-recorded' as const : unknown ? 'unknown' as const : 'clear' as const, people: total.people, atLeast: unknown },
    },
    proposals, outside: outsideSends, mango,
    /** For the agent's own proposals up to now: different people reached, and those its own messages alone would have written to twice. */
    ...(reached ? { own: { people: Number(reached.results[0]!.people), twice: hitRows.find(row => row.level === 'plan' && row.proposal_id === agentId)?.people ?? 0 } } : {}),
    /** Saved customer flows whose messages this period cannot hold in full. */
    customerFlows: flows.filter(flow => flow.started === null || flow.started > from).length,
    loads: loads.map(({ report, complete, undone, loadedBy, erasedSince: _erased, ...load }) => ({ ...load, complete: Boolean(complete), undone: Boolean(undone), byManager: loadedBy.startsWith('agent:'),
      ...JSON.parse(report) as { bad: Array<{ reason: string; count: number; rows: number[] }>; notes: string[] }, badRows: load.bad })),
    archives: await archivesWithCopies(db),
    needs: [
      ...(needRows!.results as Array<{ agent: string; needs: string }>).flatMap(row => (JSON.parse(row.needs) as string[]).map(text => ({ from: row.agent, text }))),
      ...ownNeeds(proposals, loaded, outsideSends).map(text => ({ from: 'Mango', text })),
    ],
  }
}
export type SwitchOnReport = Awaited<ReturnType<typeof switchOnReport>>

/** The page's collision without its people. What went out near a proposal is a possible collision, whoever got it, so
 * "clear" here is always clear on the page too. The agent's own proposals hold only people Mango counted by rule, so
 * those are compared person by person. */
function agentCollision(proposal: { people: number | null; counted: boolean }, reasons: string[], near: Went[], plan: Hit[]) {
  const copies = near.reduce((n, row) => n + row.sent + row.unknown, 0) + plan.reduce((n, row) => n + row.people, 0)
  const reachable = proposal.counted && proposal.people! > 0
  return {
    state: plan.length ? 'overlap' as const : reachable && near.some(row => row.sent) ? 'possible' as const
      : reasons.length || reachable && near.length ? 'unknown' as const : 'clear' as const,
    atMost: !proposal.counted ? null : reasons.length ? proposal.people : Math.min(proposal.people!, copies),
    near, plan, reasons: reachable && near.some(row => row.unknown) ? [...reasons, unclear] : reasons,
  }
}

/** What only the owner can settle, from the evidence on this page. */
function ownNeeds(proposals: Array<{ counted: boolean; collision: { people: number; reasons: string[] } }>, loaded: LoadRow[], sends: Array<{ collides: boolean; subject: string; campaign: string }>) {
  const needs: string[] = []
  if (!proposals.length) needs.push('Ask your manager to record here what it would have sent in this period.')
  if (!loaded.length) needs.push('Load a file of what your scripts sent. Until then, whether anyone would have been written to twice is unknown.')
  else if (proposals.some(row => row.collision.reasons.includes(gap))) needs.push('Load everything your scripts sent for the whole period, a day beyond at each end, and tick that the file is complete. A zero cannot be trusted before that.')
  if (proposals.some(row => row.collision.reasons.includes(joined))) needs.push('People were added to Mango after a file was loaded. Load that file again, then remove the old load.')
  const bad = loaded.reduce((n, load) => n + load.bad, 0)
  if (bad) needs.push(`${bad} loaded ${bad === 1 ? 'row' : 'rows'} could not be read. Fix the file, load it again, then remove the old load.`)
  const names = [...new Set(sends.filter(row => row.collides).map(row => row.subject || row.campaign))]
  if (names.length) needs.push(`Decide who sends from now on. Stop the script behind ${names.slice(0, 3).map(name => `“${name}”`).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} before you turn sending on, or ask your manager to hold those messages.`)
  return needs
}
