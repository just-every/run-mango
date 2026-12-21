import { withoutRelayRequest } from '../audience/relay-evidence'
import { ToolRefusal } from '../../../vendor/base/agent-door/index.ts'

const dayMs = 86_400_000
const refused = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })

export const confirmedOptInsDefinition = 'An email address counts once per list (the consent record\'s message category) on the UTC date of its first affirmative '
  + 'confirmation in the window: a consent record that required confirmation and was confirmed, by the recipient pressing Confirm in Mango\'s '
  + 'confirmation mail, or carried in from an import with the earlier platform\'s confirmation time. Pending submissions, expired or never-sent '
  + 'confirmations, single opt-in records (no confirmation step) and repeat records for an address already counted are left out and shown '
  + 'beside the count. Erased contacts take their consent records with them. confirmation_rate follows the addresses that submitted a '
  + 'confirmation-required signup in the window and counts those confirmed by as_of.'
const source = 'Mango consent records: consent_evidence with its consent_confirmations, email channel, read in one snapshot.'

type Window = { from: number; to: number }

/** A UTC date (YYYY-MM-DD, midnight) or an ISO instant with Z. */
function instant(field: string, value: unknown) {
  if (typeof value !== 'string') throw refused(field, `Pass ${field} as a UTC date (YYYY-MM-DD) or an ISO instant ending in Z.`)
  const text = /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00.000Z` : value
  const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?Z$/.test(text) ? Date.parse(text) : NaN
  if (!Number.isFinite(at)) throw refused(field, `Pass ${field} as a UTC date (YYYY-MM-DD) or an ISO instant ending in Z.`)
  return at
}

/** [from,to) in UTC. Left out: the 30 whole UTC days before today. */
export function optInWindow(args: Record<string, unknown>, now: number): Window {
  const today = Math.floor(now / dayMs) * dayMs
  const to = args.to === undefined ? today : instant('to', args.to)
  const from = args.from === undefined ? to - 30 * dayMs : instant('from', args.from)
  if (from >= to) throw refused('from', 'from must be earlier than to; the window is [from,to) in UTC.')
  return { from, to }
}

const iso = (at: number) => new Date(at).toISOString()

type ConfirmedRow = { list: string; day: string; confirmed: number; via_link: number; duplicates: number }
type CohortRow = { list: string; addresses: number; confirmed: number; pending: number; unconfirmed: number; duplicates: number }
type DirectRow = { list: string; addresses: number }

/** Distinct confirmed opt-ins by list and confirmation date, with what was left out and why. Counts only; never an address. */
export async function confirmedOptIns(db: D1Database, window: Window, list: string | undefined, now: number) {
  const asOf = now, through = Math.min(window.to, asOf)
  const base = { window: { from: iso(window.from), to: iso(window.to) }, as_of: iso(asOf), source, definition: confirmedOptInsDefinition }
  const only = list === undefined ? '' : ' AND e.message_category=?'
  const bind = (...values: unknown[]) => list === undefined ? values : [...values, list]
  let rows
  try {
    rows = await db.batch<Record<string, unknown>>([
      db.prepare("SELECT covered_from FROM list_growth_baseline WHERE channel='email'"),
      db.prepare("SELECT DISTINCT message_category list FROM consent_evidence WHERE channel='email' ORDER BY list"),
      // One row per list and address: the earliest confirmation in the window decides the date and how it was confirmed.
      db.prepare(`SELECT list, strftime('%Y-%m-%d', first/1000, 'unixepoch') day, count(*) confirmed, sum(via_link) via_link, sum(records-1) duplicates
        FROM (SELECT e.message_category list, e.destination, min(e.confirmed_at) first, c.id IS NOT NULL via_link, count(*) records
          FROM consent_evidence e LEFT JOIN consent_confirmations c ON c.consent_evidence_id=e.id AND c.confirmed_at IS NOT NULL
          WHERE e.channel='email' AND e.confirmation_required=1 AND ${withoutRelayRequest()} AND e.confirmed_at>=? AND e.confirmed_at<?${only}
          GROUP BY e.message_category, e.destination)
        GROUP BY list, day ORDER BY list, day`).bind(...bind(window.from, through)),
      // The window's confirmation-required submissions, one per list and address, and where each stands at as_of.
      db.prepare(`SELECT list, count(*) addresses, sum(confirmed) confirmed, sum(NOT confirmed AND live) pending,
          sum(NOT confirmed AND NOT live) unconfirmed, sum(records-1) duplicates
        FROM (SELECT e.message_category list, e.destination, count(*) records,
            max(e.confirmed_at IS NOT NULL AND e.confirmed_at<=? AND ${withoutRelayRequest()}) confirmed,
            max(c.id IS NOT NULL AND c.confirmed_at IS NULL AND c.expires_at>?) live
          FROM consent_evidence e LEFT JOIN consent_confirmations c ON c.consent_evidence_id=e.id
          WHERE e.channel='email' AND e.confirmation_required=1 AND e.occurred_at>=? AND e.occurred_at<?${only}
          GROUP BY e.message_category, e.destination)
        GROUP BY list ORDER BY list`).bind(...bind(asOf, asOf, window.from, through)),
      db.prepare(`SELECT e.message_category list, count(DISTINCT e.destination) addresses FROM consent_evidence e
        WHERE e.channel='email' AND e.confirmation_required=0 AND e.occurred_at>=? AND e.occurred_at<?${only}
        GROUP BY e.message_category ORDER BY list`).bind(...bind(window.from, through)),
    ])
  } catch (error) {
    return { ...base, status: 'read_failure' as const, reason: `Mango could not read its consent records: ${error instanceof Error ? error.message : String(error)}. No count is given.` }
  }
  const [baseline, known, confirmed, cohort, direct] = rows.map(result => result.results)
  const coveredFrom = Number(baseline![0]?.covered_from)
  if (!Number.isFinite(coveredFrom)) return { ...base, status: 'read_failure' as const, reason: 'Mango has no recorded start for its email list coverage (list_growth_baseline). No count is given.' }
  const lists = new Set<string>(['newsletter', ...known!.map(row => String(row.list))])
  if (list !== undefined && !lists.has(list)) {
    return { ...base, status: 'no_source' as const, list,
      reason: `Mango holds no consent records for list "${list}" and does not capture it, so it cannot count its confirmed opt-ins. Lists Mango holds: ${[...lists].join(', ')}.`,
      needed: 'Each opt-in recorded in Mango for this list as a consent record that requires confirmation, with its confirmation time: a Mango signup form, an API capture with consent, or an import that carries confirmation times.' }
  }
  const gaps = [
    ...(window.from < coveredFrom ? [`Mango's email list coverage starts ${iso(coveredFrom)}. Earlier confirmations count only where Mango holds their records, such as imports that carried the earlier platform's confirmation times.`] : []),
    ...(window.to > asOf ? [`The window is still open: it is counted through as_of ${iso(asOf)}.`] : []),
  ]
  const emptyList = (name: string) => ({ list: name, ...(name === 'newsletter' ? { audience_id: 'newsletter' } : {}), confirmed: 0,
    by_confirmation_date: [] as Array<{ date: string; confirmed: number }>, confirmed_by: { confirmation_link: 0, imported_confirmation_time: 0 },
    repeat_confirmations: 0, submissions: { addresses: 0, confirmed: 0, pending: 0, unconfirmed: 0, duplicate_submissions: 0 }, single_opt_in_not_counted: 0 })
  const byList = new Map<string, ReturnType<typeof emptyList>>()
  const entry = (name: string) => { let value = byList.get(name); if (!value) byList.set(name, value = emptyList(name)); return value }
  entry(list ?? 'newsletter')
  for (const row of confirmed as ConfirmedRow[]) {
    const item = entry(row.list), count = Number(row.confirmed)
    item.confirmed += count; item.by_confirmation_date.push({ date: row.day, confirmed: count })
    item.confirmed_by.confirmation_link += Number(row.via_link); item.confirmed_by.imported_confirmation_time += count - Number(row.via_link)
    item.repeat_confirmations += Number(row.duplicates)
  }
  for (const row of cohort as CohortRow[]) entry(row.list).submissions = { addresses: Number(row.addresses), confirmed: Number(row.confirmed),
    pending: Number(row.pending), unconfirmed: Number(row.unconfirmed), duplicate_submissions: Number(row.duplicates) }
  for (const row of direct as DirectRow[]) entry(row.list).single_opt_in_not_counted = Number(row.addresses)
  const perList = [...byList.values()].sort((a, b) => a.list.localeCompare(b.list))
  const sum = (pick: (item: ReturnType<typeof emptyList>) => number) => perList.reduce((total, item) => total + pick(item), 0)
  const numerator = sum(item => item.submissions.confirmed), denominator = sum(item => item.submissions.addresses)
  return { ...base, status: gaps.length ? 'partial' as const : 'complete' as const,
    coverage: { from: iso(coveredFrom), through: iso(through), gaps },
    confirmed: sum(item => item.confirmed),
    confirmation_rate: { numerator, denominator, rate: denominator ? numerator / denominator : null },
    excluded: { pending: sum(item => item.submissions.pending), unconfirmed: sum(item => item.submissions.unconfirmed),
      duplicate_submissions: sum(item => item.submissions.duplicate_submissions), repeat_confirmations: sum(item => item.repeat_confirmations),
      single_opt_in: sum(item => item.single_opt_in_not_counted) },
    by_list: perList }
}
