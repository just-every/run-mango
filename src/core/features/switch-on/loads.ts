import { ulid } from '@/core/shared/ids'
import { newsletterCopiesPath } from '../move-in/outside-overlap'
import { copyKeys, maxMessages, pauseMs, type OutsideFile, type OutsideRow } from './outside-rows'

export type NewLoad = { source: string; fileName: string; loadedBy: string; archiveId?: string; from: number | null; to: number | null; complete: boolean; file: OutsideFile }
const page = 2000
const listed = 200

/** Save one load in a single batch. The load row is first, so an agent door write can lead with it. */
export async function outsideLoad(db: D1Database, salt: string, input: NewLoad, now: number) {
  const id = ulid(now), { file } = input
  const messages = new Map<string, { id: string; campaign: string; subject: string }>()
  const notes = [...file.notes]
  // One campaign name can cover many issues, so each keeps its own subject unless subjects are personal.
  const subjects = (row: OutsideRow) => JSON.stringify([row.campaign, row.subject])
  const personal = new Set(file.rows.map(subjects)).size > maxMessages
  if (personal) notes.push(`There are more than ${maxMessages} different subjects, so each campaign shows only one of them.`)
  const beyond = file.rows.filter(row => input.from !== null && row.at < input.from || input.to !== null && row.at >= input.to).length
  if (beyond) notes.push(`${beyond.toLocaleString('en-AU')} ${beyond === 1 ? 'row was' : 'rows were'} sent outside the dates given for this file. Check the dates.`)
  const keys = copyKeys(salt, input.source, file.rows)
  const copies = file.rows.map((row, index) => {
    const name = personal ? row.campaign || row.subject : subjects(row)
    let message = messages.get(name)
    if (!message) messages.set(name, message = { id: ulid(now), campaign: row.campaign, subject: row.subject })
    return { k: keys[index]!.key, p: keys[index]!.other, m: message.id, a: row.at, o: row.outcome, e: row.email }
  })
  let known = 0
  for (let start = 0; start < copies.length; start += page) known += (await db.prepare(
    'SELECT count(*) n FROM json_each(?) j JOIN contact_email_addresses a ON a.email=j.value')
    .bind(JSON.stringify(copies.slice(start, start + page).map(copy => copy.e))).first<{ n: number }>())!.n
  const bad = [...file.bad].map(([reason, rows]) => ({ reason, count: rows.length, rows: rows.slice(0, listed) }))
  const counts = { rows_read: file.read, rows_kept: copies.length, rows_repeated: file.repeated,
    rows_bad: bad.reduce((total, item) => total + item.count, 0), not_in_mango: copies.length - known }
  const statements = [
    db.prepare(`INSERT INTO switchon_loads(id,source,file_name,loaded_by,archive_id,from_at,to_at,complete,rows_read,rows_kept,rows_repeated,rows_bad,not_in_mango,report_json,loaded_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(id, input.source, input.fileName, input.loadedBy, input.archiveId ?? null, input.from, input.to, input.complete && !file.partial ? 1 : 0,
      ...Object.values(counts), JSON.stringify({ bad, notes }), now),
    db.prepare(`INSERT INTO switchon_messages(id,load_id,campaign,subject)
      SELECT json_extract(value,'$.id'),?,json_extract(value,'$.campaign'),json_extract(value,'$.subject') FROM json_each(?)`)
      .bind(id, JSON.stringify([...messages.values()])),
  ]
  // Only an address Mango already holds becomes a link. Anyone else is a count.
  for (let start = 0; start < copies.length; start += page) statements.push(db.prepare(`INSERT INTO switchon_copies(load_id,row_key,message_id,sent_at,outcome,address_id)
    SELECT ?1,CASE WHEN json_extract(j.value,'$.p') IS NULL OR EXISTS(SELECT 1 FROM switchon_copies WHERE row_key=json_extract(j.value,'$.k')) THEN json_extract(j.value,'$.k')
        ELSE COALESCE((SELECT row_key FROM switchon_copies WHERE row_key=json_extract(j.value,'$.p') AND abs(sent_at-json_extract(j.value,'$.a'))<${pauseMs} LIMIT 1),json_extract(j.value,'$.k')) END,json_extract(j.value,'$.m'),json_extract(j.value,'$.a'),json_extract(j.value,'$.o'),
      (SELECT id FROM contact_email_addresses WHERE email=json_extract(j.value,'$.e')) FROM json_each(?2) j`)
    .bind(id, JSON.stringify(copies.slice(start, start + page))))
  return { id, statements, result: { load_id: id, ...counts, bad, notes } }
}

export const removeLoad = (db: D1Database, id: string, agent?: string) =>
  db.prepare(`DELETE FROM switchon_loads WHERE id=? ${agent ? 'AND loaded_by=?' : ''}`).bind(id, ...(agent ? ['agent:' + agent] : []))

/** Applied archive imports whose copy report can be used here. An erasure retires an earlier archive (outside-overlap). */
export async function archivesWithCopies(db: D1Database) {
  return (await db.prepare(`SELECT a.id,a.name,a.applied_at appliedAt,e.ordinal FROM move_in_archives a
    JOIN move_in_archive_entries e ON e.archive_id=a.id AND e.path=? AND e.part='raw:reports' AND e.size BETWEEN 1 AND 1048576
    WHERE a.state='applied' AND EXISTS(SELECT 1 FROM move_in_archive_chunks WHERE archive_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM switchon_loads WHERE archive_id=a.id)
      AND NOT EXISTS(SELECT 1 FROM lifecycle_audit_entries WHERE entity_type='contact' AND action='erased' AND occurred_at>=a.created_at)
    ORDER BY a.applied_at DESC LIMIT 20`).bind(newsletterCopiesPath).all<{ id: string; name: string; appliedAt: number; ordinal: number }>()).results
}
