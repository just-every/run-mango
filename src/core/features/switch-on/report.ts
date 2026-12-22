import { marketingOccurrenceSql, unresolvedHandoff } from '../lifecycle/marketing-history'
import { marketingFrequencyWindowMs } from '../lifecycle/policies'
import { archivesWithCopies } from './loads'

const day = 86_400_000
/** Two messages to one person inside Mango's own email frequency limit are a collision. */
export const nearMs = marketingFrequencyWindowMs('email')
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
// A person can hold several addresses.
const hits = `hits AS MATERIALIZED (
    SELECT p.id proposal_id,a.contact_id person,s.outcome,'outside' origin,s.source,s.campaign,s.subject,s.sent_at at
    FROM switchon_proposals p JOIN switchon_people w ON w.proposal_id=p.id JOIN contact_email_addresses a ON a.id=w.address_id
      JOIN contact_email_addresses o ON o.contact_id=a.contact_id JOIN sent s ON s.address_id=o.id AND s.outcome<>'rejected'
    WHERE p.would_to>=?3 AND (abs(s.sent_at-w.would_at)<${nearMs}
      OR (s.subject<>'' AND lower(s.subject)=lower(p.subject) AND abs(s.sent_at-w.would_at)<${sameSubjectMs}))
    UNION ALL
    SELECT p.id,a.contact_id,${ownOutcome},'mango','',r.campaign_id,v.email_subject,${ownTime}
    FROM switchon_proposals p JOIN switchon_people w ON w.proposal_id=p.id JOIN contact_email_addresses a ON a.id=w.address_id
      JOIN recipient_steps r ON r.contact_id=a.contact_id AND r.channel='email' JOIN campaign_revisions v ON v.id=r.revision_id
    WHERE p.would_to>=?3 AND r.campaign_id IS NOT p.campaign_id AND ${ownWent} AND (abs(${ownTime}-w.would_at)<${nearMs}
      OR (v.email_subject<>'' AND lower(v.email_subject)=lower(p.subject) AND abs(${ownTime}-w.would_at)<${sameSubjectMs})))`
const people = "count(DISTINCT person) FILTER(WHERE outcome='accepted') people,count(DISTINCT person) FILTER(WHERE outcome='unknown') possible"

type Hit = { level: 'message' | 'proposal' | 'all'; proposal_id: string; origin: 'outside' | 'mango'; source: string; campaign: string; subject: string; people: number; possible: number; first: number; last: number }
type Group = { source: string; campaign: string; subject: string; first: number; last: number; sent: number; refused: number; unknown: number; notInMango: number }
type ProposalRow = { id: string; agentId: string; agent: string; ref: string; kind: 'issue' | 'welcome'; subject: string; words: string; audience: string; campaignId: string | null
  from: number; to: number; counted: number; stated: number | null; note: string; recordedAt: number; people: number; newest: number | null }
type LoadRow = { id: string; source: string; fileName: string; loadedBy: string; archiveId: string | null; from: number | null; to: number | null; complete: number
  read: number; kept: number; repeated: number; bad: number; notInMango: number; report: string; loadedAt: number; undone: number; erasedSince: number }

const gap = 'The loads do not hold everything sent in the day either side of this.'
const messageKey = (row: { source: string; campaign: string; subject: string }) => JSON.stringify([row.source, row.campaign || row.subject])
const sendKey = (row: { source: string; campaign: string; subject: string; first: number }) => messageKey(row) + Math.floor(row.first / day)

/** Are all outside sends from `from` to `to` known? Only a load marked complete can say so. */
function covered(loads: LoadRow[], from: number, to: number, newest: number | null) {
  let reached = from
  const spans = loads.filter(load => load.complete && load.from !== null && load.to !== null
    // A person added after the load was only counted as a stranger in it. One erased since and back again lost their link to it.
    && (!load.notInMango && !load.erasedSince || newest === null || load.loadedAt >= newest)).sort((a, b) => a.from! - b.from!)
  for (const load of spans) if (load.from! <= reached) reached = Math.max(reached, load.to!)
  return reached >= to
}

const proposalColumns = `p.id,p.agent_id agentId,p.agent_name agent,p.ref,p.kind,p.subject,p.words,p.audience,p.campaign_id campaignId,p.would_from "from",p.would_to "to",
  p.counted,p.stated_people stated,p.note,p.recorded_at recordedAt,count(DISTINCT a.contact_id) people,max((SELECT max(o.created_at) FROM contact_email_addresses o WHERE o.contact_id=a.contact_id)) newest`
const loadColumns = `l.id,l.source,l.file_name fileName,l.loaded_by loadedBy,l.archive_id archiveId,l.from_at "from",l.to_at "to",l.complete,l.rows_read read,l.rows_kept kept,
  l.rows_repeated repeated,l.rows_bad bad,l.not_in_mango notInMango,l.report_json report,l.loaded_at loadedAt,(l.archive_id IS NOT NULL AND a.state IS NOT 'applied') undone,
  EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE entity_type='contact' AND action='erased' AND occurred_at>=l.loaded_at) erasedSince`

export async function switchOnReport(db: D1Database, days: number, now: number) {
  const from = now - days * day, span = [from, now + 1]
  // A send before the period can still collide with a proposal that starts in it or runs into it.
  const since = `(SELECT min(would_from) FROM switchon_proposals WHERE would_to>=?3)-${sameSubjectMs}`
  const [proposalRows, loadRows, needRows, groups, own, matched] = await db.batch<Record<string, unknown>>([
    db.prepare(`SELECT ${proposalColumns} FROM switchon_proposals p LEFT JOIN switchon_people w ON w.proposal_id=p.id
      LEFT JOIN contact_email_addresses a ON a.id=w.address_id WHERE p.would_to>=? GROUP BY p.id ORDER BY p.would_from,p.id`).bind(from),
    db.prepare(`SELECT ${loadColumns} FROM switchon_loads l LEFT JOIN move_in_archives a ON a.id=l.archive_id ORDER BY l.loaded_at DESC,l.id DESC`),
    db.prepare('SELECT agent_name agent,needs_json needs FROM switchon_needs ORDER BY recorded_at DESC'),
    db.prepare(`WITH ${outside('?1')} SELECT source,campaign,min(subject) subject,min(sent_at) first,max(sent_at) last,
      count(*) FILTER(WHERE outcome='accepted') sent,count(*) FILTER(WHERE outcome='rejected') refused,count(*) FILTER(WHERE outcome='unknown') unknown,
      count(*) FILTER(WHERE address_id IS NULL) notInMango FROM sent
      GROUP BY source,campaign,CASE WHEN campaign='' THEN subject END,sent_at/${day} ORDER BY first`).bind(...span),
    db.prepare(`SELECT c.id campaignId,min(v.email_subject) subject,min(${ownTime}) first,max(${ownTime}) last,
      count(*) FILTER(WHERE ${ownOutcome}='accepted') sent,count(*) FILTER(WHERE ${ownOutcome}='unknown') unknown
      FROM campaigns c JOIN recipient_steps r ON r.campaign_id=c.id JOIN campaign_revisions v ON v.id=r.revision_id
      WHERE r.channel='email' AND ${ownWent} AND ${ownTime}>=? AND ${ownTime}<? GROUP BY c.id,${ownTime}/${day} ORDER BY first`).bind(...span),
    // Distinct people per message, per proposal and overall, from one pass over the matches.
    db.prepare(`WITH ${outside(since)},${hits}
      SELECT 'message' level,proposal_id,origin,source,campaign,min(subject) subject,${people},min(at) first,max(at) last FROM hits
        GROUP BY proposal_id,origin,source,campaign,CASE WHEN campaign='' THEN subject END,at/${day}
      UNION ALL SELECT 'proposal',proposal_id,NULL,NULL,NULL,NULL,${people},NULL,NULL FROM hits GROUP BY proposal_id
      UNION ALL SELECT 'all',NULL,NULL,NULL,NULL,NULL,${people},NULL,NULL FROM hits
      ORDER BY people DESC,first`).bind(from, now + 1, from),
  ])
  const loads = loadRows!.results as LoadRow[], loaded = loads.filter(load => !load.undone)
  const hitRows = matched!.results as Hit[]
  const perProposal = new Map(hitRows.filter(row => row.level === 'proposal').map(row => [row.proposal_id, row]))
  const collidedMessages = new Set<string>()
  const proposals = (proposalRows!.results as ProposalRow[]).map(({ newest, counted, ...row }) => {
    const found = perProposal.get(row.id)
    const reasons = !counted ? ['Mango could not match people, because the manager gave no segment Mango can count.']
      : !loaded.length ? ['Nothing your scripts sent is loaded.']
      : !covered(loaded, row.from - nearMs, row.to + nearMs, newest) ? [gap]
      : !covered(loaded.filter(load => !load.bad), row.from - nearMs, row.to + nearMs, newest) ? ['Some loaded rows could not be read.'] : []
    if (found?.possible) reasons.push('Some matching rows do not say whether the message was sent.')
    const matches = hitRows.filter(hit => hit.level === 'message' && hit.proposal_id === row.id)
    for (const hit of matches) if (hit.people) collidedMessages.add(sendKey(hit))
    return { ...row, people: counted ? row.people : row.stated, counted: Boolean(counted), collision: {
      state: found?.people ? 'overlap' as const : reasons.length ? 'unknown' as const : 'clear' as const,
      people: found?.people ?? 0, possible: found?.possible ?? 0, reasons,
      with: matches.map(({ proposal_id: _id, level: _level, ...hit }) => hit) } }
  })
  const outsideSends = (groups!.results as Group[]).map(row => ({ ...row, collides: collidedMessages.has(sendKey(row)) }))
  const mango = (own!.results as Array<{ campaignId: string; subject: string; first: number; last: number; sent: number; unknown: number }>)
    .map(row => ({ ...row, collides: collidedMessages.has(sendKey({ source: '', campaign: row.campaignId, subject: row.subject, first: row.first })) }))
  const total = hitRows.find(row => row.level === 'all')!
  const unknown = proposals.some(row => row.collision.reasons.length > 0)
  const sum = <T>(rows: T[], pick: (row: T) => number) => rows.reduce((n, row) => n + pick(row), 0)
  const messages = (rows: Group[]) => new Set(rows.map(messageKey)).size
  return {
    days, from, asOf: now,
    totals: {
      proposed: { messages: proposals.length, copies: sum(proposals, row => row.people ?? 0), uncounted: proposals.filter(row => row.people === null).length },
      // A load for other dates says nothing about this period.
      outside: { loaded: outsideSends.length > 0 || loaded.some(load => load.complete && load.to !== null && load.to > from), messages: messages(outsideSends), sent: sum(outsideSends, row => row.sent), refused: sum(outsideSends, row => row.refused), unknown: sum(outsideSends, row => row.unknown) },
      mango: { messages: new Set(mango.map(row => row.campaignId)).size, sent: sum(mango, row => row.sent), unknown: sum(mango, row => row.unknown) },
      collisions: { state: total.people ? 'overlap' as const : !proposals.length ? 'none-recorded' as const : unknown ? 'unknown' as const : 'clear' as const, people: total.people, atLeast: unknown },
    },
    proposals, outside: outsideSends, mango,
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

/** What only the owner can settle, from the evidence on this page. */
function ownNeeds(proposals: Array<{ counted: boolean; collision: { people: number; reasons: string[] } }>, loaded: LoadRow[], sends: Array<{ collides: boolean; subject: string; campaign: string }>) {
  const needs: string[] = []
  if (!proposals.length) needs.push('Ask your manager to record here what it would have sent in this period.')
  if (!loaded.length) needs.push('Load a file of what your scripts sent. Until then, whether anyone would have been written to twice is unknown.')
  else if (proposals.some(row => row.collision.reasons.includes(gap))) needs.push('Load everything your scripts sent for the whole period, a day beyond at each end, and tick that the file is complete. A zero cannot be trusted before that.')
  const bad = loaded.reduce((n, load) => n + load.bad, 0)
  if (bad) needs.push(`${bad} loaded ${bad === 1 ? 'row' : 'rows'} could not be read. Fix the file, load it again, then remove the old load.`)
  const names = [...new Set(sends.filter(row => row.collides).map(row => row.subject || row.campaign))]
  if (names.length) needs.push(`Decide who sends from now on. Stop the script behind ${names.slice(0, 3).map(name => `“${name}”`).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''} before you turn sending on, or ask your manager to hold those messages.`)
  return needs
}
