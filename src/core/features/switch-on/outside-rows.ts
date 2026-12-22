import { createHash } from 'node:crypto'
import { csvRowError, parseCsv } from '../audience/csv'

export type Outcome = 'accepted' | 'rejected' | 'unknown'
export type OutsideRow = { email: string; at: number; campaign: string; subject: string; outcome: Outcome; copy: string }
export type OutsideFile = { rows: OutsideRow[]; read: number; repeated: number; bad: Map<string, number[]>; notes: string[]
  /** The file shows copies it does not hold a row for, so it can never be every send. */
  partial?: boolean }
/** The whole file cannot be read as past sends, so nothing is saved. */
export class OutsideFileRefused extends Error {}

export const maxOutsideRows = 50_000
export const maxMessages = 500
/** Copies of one message on both sides of UTC midnight are one send, unless they paused this long. */
export const pauseMs = 3_600_000
const day = 86_400_000

// The most exact name comes first, because a log can hold several of them.
const columns = Object.entries({
  to: ['to', 'email', 'email_address', 'recipient', 'to_email', 'recipient_email', 'address'],
  sent_at: ['sent_at', 'sent_time', 'send_time', 'timestamp', 'datetime', 'date', 'time', 'sent', 'created_at'],
  subject: ['subject', 'subject_line', 'title', 'email_subject'],
  campaign: ['campaign', 'campaign_id', 'campaign_name', 'template', 'type', 'message_type'],
  status: ['status', 'state', 'result', 'outcome', 'disposition', 'event'],
  id: ['message_id', 'messageid', 'sg_message_id', 'provider_message_id', 'msg_id', 'copy_id', 'id'],
})

const outcomes: Record<string, Outcome> = {}
for (const [outcome, words] of Object.entries({
  accepted: ['accepted', 'sent', 'delivered', 'ok', 'success', 'processed', 'open', 'opened', 'click', 'clicked', '200', '202', 'true'],
  rejected: ['rejected', 'failed', 'bounced', 'bounce', 'dropped', 'error', 'blocked', 'skipped', 'suppressed', 'false'],
})) for (const word of words) outcomes[word] = outcome as Outcome
const engaged = new Set(['open', 'opened', 'click', 'clicked'])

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
  const found: Array<{ row: OutsideRow; word: string }> = [], latest = new Map<string, { row: OutsideRow; word: string }>()
  const steps = new Map<string, { row: OutsideRow; word: string }>()
  let repeated = 0, disagreed = 0, unstated = 0, opens = 0, stages = 0
  records.forEach((record, index) => {
    const reject = (reason: string) => { const rows = bad.get(reason); if (rows) rows.push(index + options.firstRow); else bad.set(reason, [index + options.firstRow]) }
    if (typeof record === 'string') return reject(record)
    const email = line(record.to).replace(/^[^<>@,;]*<([^<>\s]+)>$/, '$1').toLowerCase()
    if (!email) return reject('No email address')
    if (email.length > 254 || !/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(email)) return reject('Email address is not valid')
    const at = instant(record.sent_at, options.offset)
    if (typeof at === 'string') return reject(at)
    if (at > options.now + 300_000) return reject('Sent time is in the future')
    const word = line(record.status).toLowerCase()
    const outcome = !options.hasStatus ? 'accepted' : Object.hasOwn(outcomes, word) ? outcomes[word]! : 'unknown'
    if (outcome === 'unknown') unstated++
    if (engaged.has(word) && !line(record.id)) opens++
    found.push({ word, row: { email, at, outcome, campaign: line(record.campaign).slice(0, 200), subject: line(record.subject).slice(0, 250), copy: line(record.id).slice(0, 300) } })
  })
  // Oldest first, so a copy keeps the time of its first row.
  for (const item of found.sort((a, b) => a.row.at - b.row.at)) {
    const { row } = item, key = copyIdentity(row), person = JSON.stringify([row.copy, row.email]), before = row.copy ? latest.get(person) : undefined
    const prior = seen.get(key) ?? (before && sameCopy(before, item) ? before.row : undefined)
    if (!row.copy && !engaged.has(item.word)) {
      const message = JSON.stringify([row.email, row.campaign, row.subject]), step = steps.get(message)
      if (step && step.word !== item.word && row.at !== step.row.at && row.at - step.row.at < 3 * day) stages++
      steps.set(message, item)
    }
    if (!prior) { seen.set(key, row); latest.set(person, item); messages.add(row.campaign || row.subject); continue }
    repeated++
    if (prior.outcome === row.outcome || row.outcome === 'unknown') continue
    if (prior.outcome === 'unknown') prior.outcome = row.outcome
    else { prior.outcome = 'unknown'; disagreed++ }
  }
  if (messages.size > maxMessages) throw new OutsideFileRefused(`This file names more than ${maxMessages} different messages. Add a campaign column so that copies of one message share a name.`)
  return { rows: [...seen.values()], read: records.length, repeated, bad, notes: [
    ...(options.hasStatus ? [] : ['There was no status column, so every row counts as sent.']),
    ...(unstated ? [`${unstated} ${unstated === 1 ? 'row does' : 'rows do'} not say clearly whether the message was sent.`] : []),
    ...(opens ? [`${opens} ${opens === 1 ? 'row records' : 'rows record'} an open or a click without a message ID, so each counts as a send.`] : []),
    ...(stages ? [`${stages} ${stages === 1 ? 'row repeats' : 'rows repeat'} a message to one person with another status and no message ID, so one email may count more than once.`] : []),
    ...(disagreed ? [`${disagreed} repeated ${disagreed === 1 ? 'row disagrees' : 'rows disagree'} about whether the message was sent, so the result is unknown.`] : []),
  ] }
}

/** What makes two rows the same copy: person, moment and message. A script's ID may name an issue or a
 * subscriber instead of one copy, so it only stands in for the exact moment within a day. */
const copyIdentity = (row: OutsideRow, days = 0) => JSON.stringify(row.copy
  ? ['id', row.copy, row.email, (row.subject || row.campaign).toLowerCase(), Math.floor(row.at / day) + days]
  : ['row', row.email, row.at, row.campaign.toLowerCase(), row.subject.toLowerCase()])
/** Is a later row with the same ID and person another event of the same copy, or a new send? */
function sameCopy(before: { row: OutsideRow; word: string }, later: { row: OutsideRow; word: string }) {
  for (const field of ['subject', 'campaign'] as const) if (before.row[field] && later.row[field]) {
    if (before.row[field].toLowerCase() !== later.row[field].toLowerCase()) return false
    break
  }
  return engaged.has(later.word) || later.row.at - before.row.at < 3 * day && !(later.word === before.word && later.row.outcome === 'accepted')
}
/** An ID without a message name is only unique within the script that made it. */
const copyKey = (salt: string, source: string, row: OutsideRow, days = 0) => createHash('sha256')
  .update(`${salt}:switch-on:${row.copy && !row.subject && !row.campaign ? source.toLowerCase() : ''}:${copyIdentity(row, days)}`).digest('hex')
/** Each row's key and, for an ID close to midnight, the key another load gave the same copy if it saw it on the other day.
 * No key is offered twice, so two rows of one file stay two copies. */
export function copyKeys(salt: string, source: string, rows: OutsideRow[]) {
  const keys = rows.map(row => copyKey(salt, source, row)), taken = new Set(keys)
  return rows.map((row, index) => {
    const into = row.at % day, side = !row.copy ? 0 : into < pauseMs ? -1 : day - into <= pauseMs ? 1 : 0
    const other = side ? copyKey(salt, source, row, side) : null
    if (!other || taken.has(other)) return { key: keys[index]!, other: null }
    taken.add(other)
    return { key: keys[index]!, other }
  })
}

/** A CSV send log with a header row. */
export function readOutsideCsv(text: string, options: { offset?: string; now: number }) {
  let parsed
  // Excel saves semicolons where a comma is the decimal mark.
  const header = text.slice(0, text.search(/[\r\n]|$/))
  try { parsed = parseCsv(text, true, header.includes(';') && !header.includes(',') ? ';' : ',') } catch (error) { throw new OutsideFileRefused(error instanceof Error ? error.message : 'This CSV cannot be read.') }
  const headers = new Map([...new Set(parsed.flatMap(row => Object.keys(row)))].map(header => [header.replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''), header]))
  const names = new Map<string, string>()
  for (const [field, known] of columns) {
    const name = known.find(name => headers.has(name))
    if (name) names.set(headers.get(name)!, field)
  }
  const found = new Set(names.values())
  if (!headers.size) throw new OutsideFileRefused('No row has the same number of fields as the header.')
  if (!found.has('to') || !found.has('sent_at')) throw new OutsideFileRefused('The file needs an email column and a sent_at column. It can also have subject, campaign, status and id.')
  const file = readOutsideRows(parsed.map(row => row[csvRowError] ?? Object.fromEntries([...names].map(([header, field]) => [field, row[header]]))),
    { ...options, firstRow: 2, hasStatus: found.has('status') })
  if (parsed.some(row => ['cc', 'bcc'].some(name => line(row[headers.get(name) ?? ''])))) {
    file.partial = true
    file.notes.push('Addresses in a cc or bcc column were not read, so this load does not count as complete. Give each person a row.')
  }
  if (file.bad.size && /\n\r?\n|\r\r/.test(text.trimEnd())) file.notes.push('Blank lines are left out of the row numbers.')
  return file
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
  if (expected !== file.rows.length) {
    file.partial = true
    file.notes.push(`The report expects ${Number(expected) || 0} copies and holds ${file.rows.length}.`)
  }
  return file
}
