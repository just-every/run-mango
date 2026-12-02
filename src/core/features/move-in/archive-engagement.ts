import { csvRows, parseCsv } from '@/core/features/audience/csv';
import { canonicalEmail } from '@/core/features/audience/identity';
import { type NormalizedImportRow } from '@/core/features/audience/import-normalize';
import type { ImportPlan } from '@/vendor/base/import-kit/src/types';
import type { ArchiveEntry } from './zip-reader';
import { ArchiveRefused } from './zip-reader';
import { archiveLimits } from './archive-limits';
import type { ArchivePart } from './archive-parts';
import type { ContentRecord } from './archive-content';

export type EngagementRow = {source: string; sourceOrdinal: number; row: number; email: string; campaign: string; kind: 'click'|'open'; at: number; link: string|null};
export type EngagementRejection = { entry: number; row: number; reason: string };
export type EngagementSummary = {rows: number; imported: number; dropped: number; reasons: Record<string,number>};
const empty = (): EngagementSummary => ({rows:0,imported:0,dropped:0,reasons:{}});

/** Engagement accepts ISO instants (uppercase T/Z, optional 1–3 fractional
 * digits, Z or ±HH:mm) and UTC CSV dates (YYYY-MM-DD HH:mm:ss, optionally
 * followed by a space and ±HHmm). No locale parsing or calendar normalization.
 */
function engagementTimestamp(value: string | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})([T ])(\d{2}):(\d{2}):(\d{2})(\.\d{1,3})?(Z|[+-]\d{2}:\d{2}| [+-]\d{4})?$/.exec(value);
  // The whole field is significant, including whitespace and a final newline.
  if (!match || match[0] !== value) return null;
  const [, y, mo, d, separator, h, mi, s, fraction, zone] = match;
  if (separator === 'T' ? !zone || zone.startsWith(' ') : fraction || (zone && !zone.startsWith(' '))) return null;
  const [year, month, day, hour, minute, second] = [y, mo, d, h, mi, s].map(Number);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > days[month - 1] || hour > 23 || minute > 59 || second > 59) return null;
  let offset = 0;
  if (zone && zone !== 'Z') {
    const digits = zone.trim().replace(':', '');
    const hours = Number(digits.slice(1, 3)), minutes = Number(digits.slice(3, 5));
    if (hours > 23 || minutes > 59) return null;
    offset = (digits[0] === '+' ? 1 : -1) * (hours * 60 + minutes) * 60_000;
  }
  // setUTCFullYear preserves four-digit years 0000–0099 without Date.UTC's
  // legacy 1900 adjustment. All components have been checked before conversion.
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, Number((fraction?.slice(1) ?? '').padEnd(3, '0')));
  return date.getTime() - offset;
}

/** Only addresses admitted by this move-in can acquire imported facts. */
export function engagementContacts(plan?: ImportPlan) {
  const contacts = new Set<string>();
  for (const entry of plan?.entries ?? []) {
    const row = entry.source.payload as unknown as NormalizedImportRow;
    if (!entry.rejection && row.email ) contacts.add(row.email);
  }
  return contacts;
}

export function reviewEngagement(parts: Array<{entry:ArchiveEntry;part:ArchivePart}>, records: ContentRecord[], addresses:Set<string>, legacyRows = false) {
  const summary=empty(), accepted:EngagementRow[]=[], rejected:EngagementRejection[]=[];
  const campaigns = new Set(records.filter(record=>record.kind==='history').map(record=>record.sourceCampaignId).filter(Boolean));
  for (const [sourceOrdinal,{entry,part}] of parts.entries()) {
    if (part.kind!=='engagement') continue;
    let rows:ReturnType<typeof parseCsv>;
    try {
      const count=Math.max(0,csvRows(entry.text!).length-1);
      if (summary.rows+count>archiveLimits.engagementRows) throw new ArchiveRefused('too-many-entries',`This archive exceeds ${archiveLimits.engagementRows} engagement rows. Export a shorter time frame.`);
      if(!count)continue;
      rows=parseCsv(entry.text!, legacyRows);
    } catch(error) {
      if(error instanceof ArchiveRefused)throw error;
      // Unparseable quoting cannot establish row boundaries, so refuse the file visibly.
      throw new ArchiveRefused('corrupt-entry', 'The engagement CSV is malformed. Correct its quoting and headers before importing.',entry.path);
    }
    for(const [index,row] of rows.entries()) {
      summary.rows++;
      const drop = (reason: string) => {
        summary.dropped++;
        summary.reasons[reason] = (summary.reasons[reason] ?? 0) + 1;
        rejected.push({ entry: sourceOrdinal, row: index + 2, reason });
      };
      if(row.__parse_error){drop('malformed-row');continue;}
      const email=canonicalEmail(row.email ?? row['email address']);
      if(!email){drop('invalid-address');continue;}
      if(!addresses.has(email)){drop('address-not-in-move-in');continue;}
      const kind=row.action?.trim().toLowerCase();
      if(kind!=='click'&&kind!=='open'){drop('unsupported-action');continue;}
      const at=engagementTimestamp(row.timestamp);
      if(at===null||at>Date.now()){drop('invalid-timestamp');continue;}
      const campaign=row.campaign_id?.trim();
      if(!campaign||!campaigns.has(campaign)){drop('campaign-not-in-move-in');continue;}
      const link=(row.url??row.link??'').trim()||null;
      if(link){try{const url=new URL(link);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error();}catch{drop('invalid-link');continue;}}
      accepted.push({source:entry.path,sourceOrdinal,row:index+2,email,campaign,kind,at,link});summary.imported++;
    }
  }
  return {summary,accepted,rejected};
}

/** Bounded native batches are idempotent. A resumed step only fills missing rows. */
export async function writeEngagement(db:D1Database,archiveId:string,review:ReturnType<typeof reviewEngagement>,addresses:Set<string>,offset:number) {
  const contacts=new Map((await db.prepare('SELECT e.email,e.contact_id FROM contact_email_addresses e JOIN contacts c ON c.id=e.contact_id WHERE c.merge_lock IS NULL AND e.email IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...addresses])).all<{email:string;contact_id:string}>()).results.map(row=>[row.email,row.contact_id]));
  const histories=new Map((await db.prepare("SELECT id,source_campaign_id FROM move_in_content WHERE archive_id=? AND kind='history' AND state='imported'").bind(archiveId)
    .all<{id:string;source_campaign_id:string}>()).results.map(row=>[row.source_campaign_id,row.id]));
  const withHistory=new Set(review.accepted.map(row=>row.email));
  const historyContacts=new Set([...contacts].filter(([email])=>withHistory.has(email)).map(([,id])=>id));
  const sorted = [...addresses].sort();
  const end = offset + 50;
  const page = sorted.slice(offset, end).map(email => {
    const contact = contacts.get(email);
    if (!contact) throw Error('An imported contact is unavailable. Continue after resolving the conflict.');
    return db.prepare(`INSERT INTO move_in_contact_history(id,archive_id,contact_id,has_history) VALUES(?,?,?,?) ON CONFLICT(archive_id,contact_id) DO NOTHING`)
      .bind(`${archiveId}:${contact}`, archiveId, contact, historyContacts.has(contact) ? 1 : 0);
  });
  // Stable source ordinals preserve row identity even when erasure redacts a source filename.
  for (const row of review.accepted.slice(Math.max(0, offset - sorted.length), Math.max(0, end - sorted.length))) {
    const contact = contacts.get(row.email), history = histories.get(row.campaign);
    if (!contact || !history) throw Error('An engagement contact or campaign changed during import. Continue after resolving the conflict.');
    page.push(db.prepare(`INSERT INTO imported_engagement_facts(id,archive_id,contact_id,history_id,source,source_row,source_ordinal,source_campaign_id,link,kind,occurred_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(archive_id,source_ordinal,source_row) DO NOTHING`)
      .bind(`${archiveId}:${row.sourceOrdinal}:${row.row}`, archiveId, contact, history, row.source, row.row, row.sourceOrdinal, row.campaign, row.link, row.kind, row.at));
  }
  if (page.length) await db.batch([...page, db.prepare("UPDATE move_in_archives SET engagement_done=max(engagement_done,?),updated_at=? WHERE id=? AND state='applying'")
    .bind(offset + page.length, Date.now(), archiveId)]);
  return offset + page.length >= sorted.length + review.accepted.length;
}
