import { createHash } from 'node:crypto'
import { csvRowError, parseCsv } from '../audience/csv'

export type Outcome = 'accepted' | 'rejected' | 'unknown'
export type OutsideRow = { email: string; at: number; campaign: string; subject: string; outcome: Outcome; copy: string }
export type OutsideFile = { rows: OutsideRow[]; read: number; repeated: number; bad: Map<string, number[]>; notes: string[] }
/** The whole file cannot be read as past sends, so nothing is saved. */
export class OutsideFileRefused extends Error {}

export const maxOutsideRows = 50_000
const maxMessages = 500

const columns: Record<string, string> = {}
for (const [field, names] of Object.entries({
  to: ['to', 'email', 'email_address', 'recipient', 'address', 'to_email', 'recipient_email'],
  sent_at: ['sent_at', 'sent', 'date', 'time', 'timestamp', 'sent_time', 'send_time', 'created_at', 'datetime'],
  subject: ['subject', 'subject_line', 'title', 'email_subject'],
  campaign: ['campaign', 'campaign_id', 'campaign_name', 'template', 'type', 'message_type'],
  status: ['status', 'state', 'result', 'outcome', 'disposition', 'event'],
  id: ['id', 'message_id', 'copy_id', 'msg_id', 'provider_message_id'],
})) for (const name of names) columns[name] = field

const outcomes: Record<string, Outcome> = {}
for (const [outcome, words] of Object.entries({
  accepted: ['accepted', 'sent', 'delivered', 'ok', 'success', 'processed', 'open', 'opened', 'click', 'clicked', '200', '202', 'true'],
  rejected: ['rejected', 'failed', 'bounced', 'bounce', 'dropped', 'error', 'blocked', 'skipped', 'false'],
})) for (const word of words) outcomes[word] = outcome as Outcome

const clock = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(:\d{2})?(\.\d+)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?$/i
export const zoneOffset = /^[+-](?:0\d|1[0-4]):[0-5]\d$/

/** An instant, or the reason it is not one. A time without a zone is never guessed. */
export function instant(value: unknown, offset?: string): number | string {
  const text = String(value ?? '').trim()
  if (!text) return 'No sent time'
  if (/^\d{10}(?:\.\d+)?$/.test(text)) return Math.round(Number(text) * 1000)
  if (/^\d{13}$/.test(text)) return Number(text)
  const parts = clock.exec(text)
  if (!parts) return 'Sent time is not a date and time Mango can read'
  const [, day, minute, second = ':00', fraction = '', zone] = parts
  // Date.parse rolls 31 February into March.
  const calendar = new Date(day + 'T00:00:00Z')
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== day) return 'Sent time is not a real date'
  if (!zone && !offset) return 'Sent time has no time zone'
  const suffix = !zone ? offset! : /^(?:z|utc|gmt)$/i.test(zone) ? 'Z' : zone.includes(':') ? zone : zone.slice(0, 3) + ':' + zone.slice(3)
  const at = Date.parse(`${day}T${minute}${second}${fraction.slice(0, 4)}${suffix}`)
  return Number.isFinite(at) ? at : 'Sent time is not a date and time Mango can read'
}

type Source = Record<string, unknown>
const line = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim()

/** Read each source row once: kept, a repeat, or bad with its row number and a reason that names nobody. */
export function readOutsideRows(records: Array<Source | string>, options: { offset?: string; firstRow: number; hasStatus: boolean; now: number }): OutsideFile {
  if (!records.length) throw new OutsideFileRefused('This file has no rows.')
  if (records.length > maxOutsideRows) throw new OutsideFileRefused(`Load up to ${maxOutsideRows.toLocaleString('en-AU')} rows at a time. Split the file by date.`)
  const bad = new Map<string, number[]>(), seen = new Map<string, OutsideRow>(), messages = new Set<string>()
  let repeated = 0, disagreed = 0, unstated = 0
  records.forEach((record, index) => {
    const reject = (reason: string) => { const rows = bad.get(reason); if (rows) rows.push(index + options.firstRow); else bad.set(reason, [index + options.firstRow]) }
    if (typeof record === 'string') return reject(record)
    const email = line(record.to).toLowerCase()
    if (!email) return reject('No email address')
    if (email.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email)) return reject('Email address is not valid')
    const at = instant(record.sent_at, options.offset)
    if (typeof at === 'string') return reject(at)
    if (at > options.now + 300_000) return reject('Sent time is in the future')
    const word = line(record.status).toLowerCase()
    const outcome = !options.hasStatus ? 'accepted' : Object.hasOwn(outcomes, word) ? outcomes[word]! : 'unknown'
    if (outcome === 'unknown') unstated++
    const row: OutsideRow = { email, at, outcome, campaign: line(record.campaign).slice(0, 200), subject: line(record.subject).slice(0, 250), copy: line(record.id).slice(0, 300) }
    const key = copyIdentity(row), prior = seen.get(key)
    if (!prior) { seen.set(key, row); messages.add(row.campaign || row.subject); return }
    repeated++
    prior.at = Math.min(prior.at, at)
    if (prior.outcome === outcome || outcome === 'unknown') return
    if (prior.outcome === 'unknown') prior.outcome = outcome
    else { prior.outcome = 'unknown'; disagreed++ }
  })
  if (messages.size > maxMessages) throw new OutsideFileRefused(`This file names more than ${maxMessages} different messages. Add a campaign column so that copies of one message share a name.`)
  return { rows: [...seen.values()], read: records.length, repeated, bad, notes: [
    ...(options.hasStatus ? [] : ['There was no status column, so every row counts as sent.']),
    ...(unstated ? [`${unstated} ${unstated === 1 ? 'row does' : 'rows do'} not say clearly whether the message was sent.`] : []),
    ...(disagreed ? [`${disagreed} repeated ${disagreed === 1 ? 'row disagrees' : 'rows disagree'} about whether the message was sent, so the result is unknown.`] : []),
  ] }
}

/** What makes two rows the same copy: the sender's own message ID, or else person, moment and message. */
const copyIdentity = (row: OutsideRow) => JSON.stringify(row.copy ? ['id', row.copy] : ['row', row.email, row.at, (row.campaign || row.subject).toLowerCase()])
/** An ID is only unique within the script that made it. */
export const copyKey = (salt: string, source: string, row: OutsideRow) => createHash('sha256')
  .update(`${salt}:switch-on:${row.copy ? source.toLowerCase() : ''}:${copyIdentity(row)}`).digest('hex')

/** A CSV send log with a header row. */
export function readOutsideCsv(text: string, options: { offset?: string; now: number }) {
  let parsed
  try { parsed = parseCsv(text) } catch (error) { throw new OutsideFileRefused(error instanceof Error ? error.message : 'This CSV cannot be read.') }
  const names = new Map<string, string>()
  for (const header of new Set(parsed.flatMap(row => Object.keys(row)))) {
    const field = columns[header.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')]
    if (field && ![...names.values()].includes(field)) names.set(header, field)
  }
  const found = new Set(names.values())
  if (!found.has('to') || !found.has('sent_at')) throw new OutsideFileRefused('The file needs an email column and a sent_at column. It can also have subject, campaign, status and id.')
  return readOutsideRows(parsed.map(row => row[csvRowError] ?? Object.fromEntries([...names].map(([header, field]) => [field, row[header]]))),
    { ...options, firstRow: 2, hasStatus: found.has('status') })
}

/** reports/newsletter-copies-v1.json, the copy report an archive import already carries (move-in/outside-overlap). */
export function readNewsletterCopies(text: string, options: { now: number }) {
  let value: unknown
  try { value = JSON.parse(text) } catch { throw new OutsideFileRefused('This JSON cannot be read.') }
  if (!Array.isArray(value) || value.length !== 6 || typeof value[1] !== 'string' || !Array.isArray(value[5]))
    throw new OutsideFileRefused('Mango reads newsletter-copies-v1 JSON or a CSV with email and sent_at columns.')
  const [source, campaign, , , expected, copies] = value
  const file = readOutsideRows(copies.map((copy: unknown) => !Array.isArray(copy) || copy.length !== 5 ? 'Row is not a newsletter copy'
    : copy[1] !== 'email' ? 'Not an email' : { id: `${source}:${campaign}:${copy[0]}`, to: copy[2], sent_at: copy[3], status: copy[4], campaign }),
  { ...options, firstRow: 1, hasStatus: true })
  if (expected !== file.rows.length) file.notes.push(`The report expects ${Number(expected) || 0} copies and holds ${file.rows.length}.`)
  return file
}
