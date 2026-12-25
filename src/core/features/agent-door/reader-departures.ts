import { ToolRefusal, defineTool } from '../../../vendor/base/agent-door/index.ts'
import type { Platform } from '@/core/shared/platform'
import { pendingErasure } from '../audience/erasure/maintenance'
import { emailRestrictions, type Restriction } from '../audience/reader-standing'
import { invalid } from './form-record'
import { iso, readerHash } from './reader-status'

/** In the order that names a person best when two were recorded in the same moment. */
const ways = ['complained', 'unsubscribed', 'bounced', 'removed_at_provider', 'blocked_by_owner', 'not_known'] as const
type Way = typeof ways[number]

/** Names what emailRestrictions read. A reason it cannot tell stays not_known. */
function wayOf({ kind, reason }: Restriction): Way {
  if (kind === 'stop') return reason === 'complained' || reason === 'complaint' ? 'complained' : 'unsubscribed'
  if (kind === 'delivery') return reason === 'import-cleaned-or-bounced' ? 'removed_at_provider' : 'bounced'
  if (reason === 'owner-block') return 'blocked_by_owner'
  return ['suppressed', 'provider-suppression', 'import-source-suppression'].includes(reason) ? 'removed_at_provider' : 'not_known'
}

type Row = { id: string; email: string; status: string; at: number | null; elsewhere: number }

function departure(row: Row, restrictions: Restriction[]) {
  const records = restrictions.map(item => ({ way: wayOf(item), at: item.at, imported: item.reason.startsWith('import-') }))
    .sort((a, b) => b.at - a.at || ways.indexOf(a.way) - ways.indexOf(b.way))
  // An unsubscribed address without a record of its own is read as mango.subscribers.status reads it.
  const last = records.find(item => item.way !== 'not_known') ?? records[0]
    ?? { way: row.status === 'unsubscribed' ? 'unsubscribed' as const : 'not_known' as const, at: row.at, imported: true }
  const left_at = iso(last.at), also = [...new Set(records.map(item => item.way))].filter(way => way !== last.way && way !== 'not_known')
  return { email: row.email, left_at, left_at_is: left_at === null ? 'not_known' : last.imported ? 'at_the_latest' : 'as_recorded', way: last.way,
    ...(also.length ? { also } : {}), ...(row.elsewhere ? { still_subscribed_at_another_address: true } : {}) }
}

const largest = 50
const beginning = { at: -1, id: '' }
const mark = ({ at, id }: { at: number | null; id: string }) => `${at ?? -1}.${id}`
function position(cursor: string | undefined) {
  if (cursor === undefined) return beginning
  const [, at, id] = /^(-1|\d{1,15})\.(.+)$/.exec(cursor) ?? []
  if (!id) throw invalid('Pass cursor exactly as an earlier answer gave it, or leave it out to start at since.')
  return { at: Number(at), id }
}

const columns = `a.id,a.email,a.channel_status status,a.channel_status_at at,c.email_status='subscribed' AND c.email<>a.email elsewhere
  FROM contact_email_addresses a JOIN contacts c ON c.id=a.contact_id WHERE a.channel_status IN ('unsubscribed','suppressed')`

export const readerDepartures = (platform: Platform) => defineTool({
  name: 'mango.subscribers.left',
  title: 'List who has left the email list',
  description: 'Keep another tool in step while the company uses both. Lists the email addresses that Mango no longer writes to since a moment, oldest first, page by page: people who said stop, and also failed mail and blocks. This answer holds addresses: use them only to stop mail there. '
    + 'mango.outside.list only tells that readers stopped and when, and this list opens it. To take every stop round all tools of the company, use mango.stops.read and mango.stops.take: they carry what a person said, and no failed mail or block. '
    + 'way is unsubscribed, complained (marked as spam), bounced (mail failed, the reader did not ask for it), blocked_by_owner, removed_at_provider (the mail provider or the earlier tool had taken the address off) or not_known. also names other ways on record. Never report one as another. '
    + 'left_at_is says how far to trust left_at: as_recorded, at_the_latest (an import tells when Mango learned of it, not when the person left) or not_known, where left_at is null. Addresses without a time come first, because they may belong here. '
    + 'Somebody who left and confirmed again is not listed. still_subscribed_at_another_address means only this address ended. An address comes again when something new is recorded about it. '
    + 'While more is true, call again with the same since and the cursor. Keep the last cursor and carry on from it later. A stop that reaches Mango late keeps its own earlier time, so also read again without a cursor from a few days back, once a day. '
    + 'Erased people are never listed. A stop whose address Mango does not hold is kept only as a hash and is not listed or counted here: check the addresses you hold with mango.subscribers.stops.',
  scope: 'subscribers:read',
  readOnly: true,
  // Readers and imports wrote these addresses.
  untrusted: true,
  classes: ['sensitive'],
  clauses: ['CONT-006', 'CONT-013', 'CONT-027', 'SURFACE-007'],
  inputSchema: { type: 'object', properties: {
    since: { type: 'string', format: 'date-time', description: 'List who left from this moment on, with a zone, such as 2026-01-31T09:00:00Z. Keep it the same while you follow a cursor.' },
    limit: { type: 'integer', minimum: 1, maximum: largest, description: `Addresses on one page. Default ${largest}.` },
    cursor: { type: 'string', maxLength: 220, description: 'The cursor of the page before. It goes on right after that page.' },
  }, required: ['since'], additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: args => [{ class: 'sensitive', facts: { measure: args.limit as number | undefined ?? largest, kind: 'reader_departures' } }],
  async run(args, ctx) {
    const db = platform.database.$client, since = Date.parse(args.since as string), limit = args.limit as number | undefined ?? largest
    if (!/(z|[+-]\d\d:?\d\d)$/i.test(args.since as string) || !Number.isFinite(since) || since > ctx.now()) throw invalid('Pass since as a past time with its zone, such as 2026-01-31T09:00:00Z.')
    const from = position(args.cursor as string | undefined)
    // A person who is being erased still has rows until the erasure is complete.
    if (await pendingErasure(db)) throw new ToolRefusal('erasure_in_progress', 'Mango is deleting a contact right now, so it lists nobody. Make the same call again in a few minutes.')
    // Both halves read the index of stopped addresses. The first holds those without a time and ends once the cursor has one.
    const { results } = await db.prepare(`SELECT * FROM (SELECT ${columns} AND a.channel_status_at IS NULL AND ?1<0 AND a.id>?2 ORDER BY a.id LIMIT ?4)
      UNION ALL SELECT * FROM (SELECT ${columns} AND a.channel_status_at>=?3 AND (a.channel_status_at,a.id)>(?1,?2) ORDER BY a.channel_status_at,a.id LIMIT ?4)
      ORDER BY at,id LIMIT ?4`).bind(from.at, from.id, Math.max(since, from.at, 0), limit + 1).all<Row>()
    const page = results.slice(0, limit)
    const left = await Promise.all(page.map(async row => departure(row, await emailRestrictions(db, email => readerHash(platform, email), row.email))))
    return { result: { left, more: results.length > limit, cursor: page.length ? mark(page.at(-1)!) : args.cursor ?? null, as_of: iso(ctx.now()) } }
  },
})
