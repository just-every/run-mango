import type { Platform } from '@/core/shared/platform'
import { sha256 } from '@/core/shared/ids'
import { heardHereReasons } from '../audience/public-resubscribe-policy'
import { outsideTool, type OutsideEvent } from '../../../vendor/base/agent-door/outside.ts'

const hour = 3_600_000
const iso = (at: number) => new Date(at).toISOString()

// Each condition repeats the words of its index in migration 0144, so SQLite can use it.
const signups = `FROM consent_evidence e WHERE e.channel='email' AND e.capture_method IN ('hosted-signup-form','embedded-signup-form','exit-intent-popup','kiosk','landing-page','paid-checkout','reader-request')
  AND e.destination NOT IN (SELECT email FROM oa_operators)`
// The same record mango.subscribers.left reads. A stop an integration recorded is its caller's own word, and an erased person is nobody's news.
const stops = `FROM surviving_opt_outs e WHERE e.channel='email' AND e.reason IN (${heardHereReasons.map(reason => `'${reason}'`).join(',')})
  AND e.destination_hash NOT IN (SELECT value FROM json_each(?4))
  AND NOT EXISTS(SELECT 1 FROM surviving_opt_outs x WHERE x.destination_hash=e.destination_hash AND x.channel='email' AND x.reason='erasure-opt-out')
  AND NOT EXISTS(SELECT 1 FROM contact_suppressions door WHERE door.destination_hash=e.destination_hash AND door.channel='email'
    AND door.cause=e.reason AND door.occurred_at=e.occurred_at AND door.provider_event_id LIKE 'integration:%')`

/** The first record of every UTC hour that has one. It steps from hour to hour through the index, so a thousand
 * stops after one letter cost as much as one. */
const hourly = (time: string, source: string) => {
  const first = (from: string) => `(SELECT e.${time} ${source} AND e.${time}>=${from} ORDER BY e.${time} LIMIT 1)`
  return `WITH RECURSIVE hours(at) AS (SELECT ${first('?2')}
    UNION ALL SELECT ${first(`(hours.at/${hour}+1)*${hour}`)} FROM hours WHERE hours.at IS NOT NULL LIMIT ?3)
    SELECT at FROM hours WHERE at>=?1`
}

export const outsideEvents = (platform: Platform) => outsideTool('mango', ['CONT-004', 'CONT-006', 'SURFACE-007', 'SURFACE-009'], async ({ since, limit }) => {
  const db = platform.database.$client, from = Date.parse(since)
  // The company's own people try their own forms and stops.
  const { results: operators } = await db.prepare('SELECT email FROM oa_operators').all<{ email: string }>()
  const own = JSON.stringify(await Promise.all(operators.map(row => sha256(`${platform.config.contactHashSalt}:${row.email}`))))
  const [joined, stopped, chosen] = await db.batch<{ at: number; id: string; contact: string }>([
    // Both walks start at the full hour, so an hour keeps its first record as its time in every look.
    db.prepare(hourly('confirmed_at', signups)).bind(from, from - from % hour, limit + 1),
    db.prepare(hourly('occurred_at', stops)).bind(from, from - from % hour, limit + 1, own),
    db.prepare(`SELECT h.id,h.occurred_at at,h.contact_id contact FROM contact_history h JOIN contacts c ON c.id=h.contact_id
      WHERE h.kind IN ('subscriber-preferences','address-changed') AND h.occurred_at>=?1 AND COALESCE(c.email,'') NOT IN (SELECT email FROM oa_operators)
        AND CASE h.kind WHEN 'subscriber-preferences' THEN json_extract(h.detail,'$.source')='Subscriber preference center'
          ELSE EXISTS(SELECT 1 FROM reader_address_changes r WHERE r.contact_id=h.contact_id AND r.id||'_address-changed'=h.id AND r.evidence_id IS NOT NULL) END
      ORDER BY h.occurred_at LIMIT ?2`).bind(from, limit),
  ])
  const windowed = (at: number) => ({ from: iso(Math.floor(at / hour) * hour), to: iso((Math.floor(at / hour) + 1) * hour) })
  const events: OutsideEvent[] = [
    // Mango welcomes a reader and keeps every stop by itself. Nobody in the company has to act on either.
    ...joined.results.map(({ at }) => ({ id: `signups:${at - at % hour}`, kind: 'signed_up', at: iso(at), waits: false,
      open: { tool: 'mango.audiences.list', args: windowed(at) } })),
    ...stopped.results.map(({ at }) => ({ id: `stops:${at - at % hour}`, kind: 'asked_to_stop', at: iso(at), waits: false,
      open: { tool: 'mango.subscribers.left', args: { since: iso(at) } } })),
    ...chosen.results.map(({ id, at, contact }) => ({ id: `choice:${id}`, kind: 'changed', at: iso(at), waits: false,
      open: { tool: 'mango.subscribers.status', args: { contact_id: contact } } })),
  ]
  return events.sort((a, b) => a.at < b.at ? -1 : a.at > b.at ? 1 : 0).slice(0, limit)
})
