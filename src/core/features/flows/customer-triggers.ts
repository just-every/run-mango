/** What can begin a customer's path: a recorded event, or a date held on the contact. */
export type CustomerTrigger = { event: string } | { date: string; months: number; days: number; hourUtc: number }
export type CustomerRules = {
  reasonId?: string; trigger: CustomerTrigger; goalEvent: string; goalLookbackDays: number
  sendWithinHours: number; enrollDays: number
}
// A date is written date:<contact property>, so one list names both kinds.
export const triggerKey = /^(?:date:[a-z][a-z0-9_]{0,99}|[a-z][a-z0-9_.-]{0,79})$/
export const keyOf = (trigger: CustomerTrigger) => 'date' in trigger ? 'date:' + trigger.date : trigger.event
/** Mango cannot read a mailbox. A reply counts once the inbox or help desk records this event. */
export const replyEvent = 'email.replied'
export const usualEvents = ['trial.started', 'trial.ending', 'job.completed', 'subscription.canceled']
export const hour = 3600000

// Store facts keep a broad kind and put the event in state. A custom event is its own kind.
export const eventName = (a: string) => `CASE WHEN ${a}.state LIKE '%.%' THEN ${a}.state ELSE ${a}.kind END`
const named = (a: string) => `((${a}.kind=? AND ${a}.state NOT LIKE '%.%') OR (${a}.state=? AND ${a}.state<>'recorded' AND ${a}.state LIKE '%.%'))`

export async function knownTriggers(db: D1Database) {
  const [events, dates] = await db.batch<{ name: string; label: string; people: number; last_at: number | null }>([
    db.prepare(`SELECT ${eventName('a')} name,count(DISTINCT a.contact_id) people,max(a.occurred_at) last_at
      FROM source_activities a WHERE a.contact_id IS NOT NULL GROUP BY 1 ORDER BY 3 DESC LIMIT 100`),
    db.prepare("SELECT key name,label FROM contact_property_definitions WHERE type='date' ORDER BY key LIMIT 100"),
  ])
  return { events: events.results.map(({ name, people, last_at }) => ({ name, people, last_at })),
    dates: dates.results.map(({ name, label }) => ({ property: name, label })) }
}

/** One row per person: the instant that starts their path, what it is about (since: the event
 * itself, or the held date when that is earlier), and the instant from which a goal event counts:
 * the event itself, or the day after the held date. The latest event wins, so a duplicate or an
 * older event recorded late never opens a second path. A contact date is
 * read as it stands now, with the same precedence as the contact page. */
export function triggerFacts(rules: CustomerRules, contacts?: string): { sql: string; params: unknown[] } {
  const { trigger } = rules, lookback = rules.goalLookbackDays * 24 * hour
  const only = contacts ? 'AND contact_id IN (SELECT value FROM json_each(?))' : ''
  const scope = contacts ? [contacts] : []
  if ('event' in trigger) return {
    sql: `SELECT a.contact_id,max(a.occurred_at) at,max(a.occurred_at) since,max(a.occurred_at)-${lookback} goal_from FROM source_activities a
      WHERE a.contact_id IS NOT NULL ${only} AND ${named('a')} GROUP BY a.contact_id`,
    params: [...scope, trigger.event, trigger.event],
  }
  const instant = `unixepoch(min(date(value,'+${trigger.months} months'),date(value,'start of month','+${trigger.months + 1} months','-1 day')),'${trigger.days >= 0 ? '+' : ''}${trigger.days} days')*1000+${trigger.hourUtc * hour}`
  return {
    sql: `SELECT contact_id,${instant} at,min(unixepoch(value)*1000,${instant}) since,min(unixepoch(value)*1000+${24 * hour},${instant})-${lookback} goal_from FROM (
      SELECT contact_id,value FROM (
        SELECT contact_id,value,row_number() OVER(PARTITION BY contact_id ORDER BY source DESC,occurred_at DESC,id DESC) latest FROM (
          SELECT contact_id,json_extract(detail,'$.newValue') value,3 source,occurred_at,id FROM contact_history
            WHERE kind='property-change' AND json_extract(detail,'$.key')=? ${only}
          UNION ALL SELECT contact_id,json_extract(fields_json,?),2,0,'' FROM integration_contact_profiles
            WHERE json_type(fields_json,?) IS NOT NULL ${only}
          UNION ALL SELECT contact_id,json_extract(detail,?),1,occurred_at,id FROM contact_history
            WHERE kind='incumbent-profile' AND json_type(detail,?) IS NOT NULL ${only}))
      WHERE latest=1 AND typeof(value)='text' AND length(value)=10 AND date(value)=value)`,
    params: [trigger.date, ...scope, `$."${trigger.date}"`, `$."${trigger.date}"`, ...scope,
      `$.fields."${trigger.date}"`, `$.fields."${trigger.date}"`, ...scope],
  }
}

/** Whether the named event is recorded for this person since the given instant. */
export function recorded(event: string, contact: string, from: string): { sql: string; params: unknown[] } {
  return { sql: `EXISTS(SELECT 1 FROM source_activities g WHERE g.contact_id=${contact} AND ${named('g')} AND g.occurred_at>=${from})`,
    params: [event, event] }
}
