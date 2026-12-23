import type { ArchiveSummary } from '../move-in/archive-review.ts'

/** Emails another tool sent before the move, with that tool's own figures. They are history to
 * read, never Mango deliveries or results, and stay apart from Mango's issues. */
export async function importedIssues(db: D1Database, search: string | undefined, limit: number, offset: number) {
  const { results: archives } = await db.prepare(`SELECT id, name, applied_at, summary_json FROM move_in_archives WHERE state = 'applied'
    ORDER BY applied_at DESC, id DESC`).all<{ id: string; name: string; applied_at: number; summary_json: string }>()
  const words = search?.trim().toLowerCase()
  const rows = [], newer = new Set<string>()
  for (const archive of archives) {
    const letters: string[] = []
    const held = (await db.prepare(`SELECT ordinal FROM move_in_content WHERE archive_id = ? AND kind = 'history' AND state = 'imported'`)
      .bind(archive.id).all<{ ordinal: number }>()).results
    const kept = new Set(held.map(row => row.ordinal))
    for (const record of (JSON.parse(archive.summary_json) as ArchiveSummary).records) {
      if (!kept.has(record.ordinal)) continue
      // A later export holds the same letters again, with fresher figures.
      const letter = JSON.stringify([record.sourceCampaignId || null, record.title, record.subject, record.sentAt])
      if (record.sourceCampaignId || record.sentAt) letters.push(letter)
      if (newer.has(letter) || (words && !`${record.title}\n${record.subject}`.toLowerCase().includes(words))) continue
      rows.push({ title: record.title, subject: record.subject, sent_at_as_exported: record.sentAt || null, source_figures: record.figures ?? null, imported_from: archive.name, imported_at: archive.applied_at })
    }
    letters.forEach(letter => newer.add(letter))
  }
  return {
    imported_issues: rows.slice(offset, offset + limit), imported_issue_total: rows.length,
    next_offset: offset + limit < rows.length ? offset + limit : null,
    note: 'These emails were sent by the earlier tool, not by Mango. An email found in more than one import is listed once, as the newest import has it. source_figures repeats that tool’s own export column by column: Mango did not count or check them, and they never join Mango’s results. '
      + 'sent_at_as_exported is the exported text with no zone added. A null figure or time was not in the export, so it is unknown, not zero.',
  }
}
