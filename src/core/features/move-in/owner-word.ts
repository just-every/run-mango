import type { NormalizedImportRow } from '../audience/import-normalize';

export const exportTimeMissing = 'source-export-creation-time-missing', exportTimeAhead = 'source-evidence-time-in-future';
const address = (row: NormalizedImportRow) => row.email || `${row.row}:${row.file}`;

/** The people of one file whose subscription rests on the owner's word, the same for a file the owner
 * chose and one an agent sent. undated have no time of their own in the file. waiting get nothing as
 * the answers stand. timeProblem says why affirmed answers leave the undated out. Somebody a file
 * lists twice is one person, and somebody another file or an opt-out keeps from mail is not counted.
 * Whoever a file with other answers leaves out waits here too: the strictest row decides. */
export function ownerWord(rows: NormalizedImportRow[], file: string) {
  const kept = rows.filter(row => !row.reason && row.status !== 'subscribed');
  const elsewhere = new Set(kept.filter(row => !row.asksConsent).map(address)), leftOut = new Set(kept.filter(row => row.asksConsent).map(address));
  const asked = rows.filter(row => row.file === file && row.asksConsent && !row.reason && !row.skipped && !['unsubscribed', 'suppressed'].includes(row.status) && !elsewhere.has(address(row)));
  const people = new Set(asked.map(address)), mailed = new Set([...people].filter(person => !leftOut.has(person)));
  // A row without a time of its own takes the time of the export, which only the owner's answer holds.
  const untimed = asked.filter(row => ![row.values.confirmed_at, row.values.occurred_at, row.values.last_changed].some(value => value?.trim()));
  return {
    people: people.size, undated: new Set(untimed.map(address)).size, waiting: people.size - mailed.size,
    timeProblem: [exportTimeMissing, exportTimeAhead].find(reason => untimed.some(row => row.warnings.includes(reason))),
  };
}
