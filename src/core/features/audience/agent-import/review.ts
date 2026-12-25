import type { D1ImportContext } from '@/vendor/base/import-kit/src/d1/index';
import { assertNoCredentials, CredentialError, credentialFieldText } from '@/vendor/base/import-kit/src/provenance/credentials';
import type { ImportPlan, SourceBundle, TargetEffect } from '@/vendor/base/import-kit/src/types';
import type { Platform } from '@/core/shared/platform';
import { agentAttestations, consentGroup, heldConsent } from '../../move-in/csv-sources';
import type { PlannedAttestation } from '../../move-in/incumbent-attestation';
import { csvCounts } from '../../move-in/csv-review';
import { exportTimeAhead, exportTimeMissing, ownerWord } from '../../move-in/owner-word';
import type { NormalizedImportRow } from '../import-normalize';
import { createAudienceImportService } from '../import-service';
import type { ImportFile } from '../import-types';
import { listedCounts } from '../listed-elsewhere';
import type { ConsentGroup, Counts, OwnerAnswers, Reasons, Review } from './manifest';

const shownRows = 20, shownReasons = 40, shownTags = 200;

/** A reason in Mango's own words. Some quote the cell they are about, and a file without a header row
 * has a person where its column names should be: neither reaches the agent. */
export function withoutPeople(text: string) {
  if (/JSON/.test(text)) return 'A value in this row that should be JSON cannot be read.';
  return text.replace(/^(Invalid timestamp|Unknown source email status|Invalid time zone specified): .*$/s, '$1.')
    .replace(/[^\s"'<>(),;:]+@[^\s"'<>(),;:]+/g, '(address)').replace(/\+?\d[\d\s().-]{6,}\d/g, '(number)');
}

/** A file without a header row: none of that line is shown or kept, the name beside the address included. */
const headerIsPerson = (headers: string[]) => headers.some(header => /\S@\S+\.\S/.test(header) || /^\+?\d[\d\s().-]{6,}\d$/.test(header.trim()));

function reasons(items: Array<{ row: NormalizedImportRow; reason: string }>): Reasons {
  const grouped = new Map<string, { total: number; rows: Map<string, number[]> }>();
  for (const { row, reason } of items) {
    const text = withoutPeople(reason), group = grouped.get(text) ?? { total: 0, rows: new Map() };
    grouped.set(text, group);
    if (++group.total <= shownRows) group.rows.set(row.file, [...group.rows.get(row.file) ?? [], row.row]);
  }
  const all = [...grouped].map(([reason, group]) => ({ reason, total: group.total, rows: [...group.rows].map(([file, rows]) => ({ file, rows: rows.sort((a, b) => a - b) })) }));
  return { total: items.length, items: all.sort((a, b) => b.total - a.total).slice(0, shownReasons) };
}

/** How many people carry each tag, from the tags of each person. */
export function tagCounts(tags: string[][]) {
  const people = new Map<string, number>();
  for (const own of tags) for (const tag of own) people.set(tag, (people.get(tag) ?? 0) + 1);
  return { total: people.size, items: [...people].sort((a, b) => b[1] - a[1]).slice(0, shownTags).map(([tag, count]) => ({ tag: withoutPeople(tag), people: count })) };
}

const notAnswered: Record<string, string> = {
  'attestation-missing': 'not answered yet', 'attestation-not-affirmed': 'not every statement is answered', 'attestation-not-sure': 'the owner is not sure', 'attestation-answered-no': 'the owner answered no',
  'attestation-scope-missing': 'the sender, category, frequency or jurisdiction is missing', 'attestation-source-name-mismatch': 'the source name was not typed as shown', 'attestation-revoked': 'the owner withdrew this answer',
  [exportTimeMissing]: 'the export creation time is missing', [exportTimeAhead]: 'the export creation time is later than now; it is asked for in UTC',
};

/** The rows and their effects in the shape every import reads. The kit plans, checks and hashes the
 * pages itself when the import starts, so nothing here stands for its fingerprint. */
function planOf(planId: string, source: SourceBundle, effects: Map<string, TargetEffect>, context: D1ImportContext): ImportPlan {
  const entries = source.records.map(record => {
    const effect = effects.get(record.sourceId), { reason } = record.payload as { reason?: string };
    return { source: record, identity: record.sourceId, effects: effect ? [effect] : [], unmapped: [], ...(reason ? { rejection: reason } : {}) };
  });
  const rejected = entries.filter(entry => entry.rejection).length;
  return { version: 1, destination: context.destination, namespace: context.namespace, mappingVersion: context.mappingVersion, principalId: context.authorization.principalId, fingerprint: planId, source, entries, diagnostics: [],
    counts: { input: entries.length, unique: entries.length, duplicates: 0, mapped: effects.size, unmapped: entries.length - effects.size - rejected, rejected, effects: effects.size, byKind: { contact: effects.size } } };
}

/** Reads the files against the audience as it is now, and writes nothing. */
export async function reviewAgentFiles(platform: Platform, planId: string, content: string, files: ImportFile[], answers: OwnerAnswers | undefined, context: D1ImportContext) {
  const db = platform.database.$client;
  const proof: PlannedAttestation[] = await agentAttestations(files, content, answers ?? {}, db);
  const input = { files, consent: answers?.consent ?? {}, attestations: answers?.attestations ?? [] };
  const { normalized, source, effects } = await createAudienceImportService(platform).readRows(input, context, db, { agent: { planId, proof } });
  const rows = normalized.rows;
  // The import kit refuses these again on every page it stores; said here, nothing has started yet.
  try { assertNoCredentials(rows.map(row => row.values)); }
  catch (error) { throw error instanceof CredentialError ? new Error(`These files hold what looks like a password or key: ${credentialFieldText(error.field)}. Take that column out and send them again.`) : error; }
  const plan = planOf(planId, source, effects, context), counts = csvCounts(plan);
  // Of the people this import writes, how each may be mailed afterwards.
  const written = plan.entries.filter(entry => entry.effects.length).map(entry => entry.source.payload as unknown as NormalizedImportRow);
  const with_ = (status: string) => written.filter(row => row.status === status).length, place = (row: NormalizedImportRow) => `${row.row}:${row.file}`;
  const writes = new Set(written.map(place));
  const total: Counts = {
    rows: rows.length, created: counts.created, updated: counts.updated,
    unchanged: rows.filter(row => row.skipped).length, rejected: counts.rejected,
    duplicates: rows.filter(row => !row.reason && !row.skipped && !row.held && !row.optOuts && !writes.has(place(row))).length,
    subscribed: with_('subscribed'), not_subscribed: written.length - with_('subscribed') - with_('unsubscribed') - with_('suppressed'),
    unsubscribed: counts.unsubscribed, suppressed: counts.suppressed,
  };
  const groups: ConsentGroup[] = files.flatMap(file => {
    const named = consentGroup(file.preset, file.name), record = proof.find(item => item.sourceKey === named.sourceKey)!;
    const { people, undated, waiting, timeProblem } = ownerWord(rows, file.name);
    // No old tool holds the wording of a plain CSV, so its people need it from the owner.
    const wordingMissing = file.preset === 'csv-subscribed' && !(input.consent.consentText?.trim() && input.consent.consentVersion?.trim());
    const accepted = record.accepted && !timeProblem && !wordingMissing;
    return people ? [{ ...named, file: file.name, people, accepted, ...(undated && heldConsent(file.preset) ? { undated } : {}), waiting,
      ...(accepted ? {} : { reason: notAnswered[timeProblem ?? record.reason ?? ''] ?? (wordingMissing ? 'the original consent text or its version is missing; a plain CSV needs both' : 'not confirmed') }) }] : [];
  });
  // One stated status shows that its column was read. A file that never needs a status is not asked for one.
  const statusUnread = files.filter(file => heldConsent(file.preset)).map(file => file.name).filter(name => {
    const read = rows.filter(row => row.file === name && !row.reason);
    return read.length > 0 && read.every(row => row.values.source_status === 'source-status-missing');
  });
  const review: Review = {
    // Written also when it is 0 or empty: a newer reading replaces the one before.
    counts: total, groups, statusUnread, stopsMail: rows.filter(row => row.stopsMail).length, listed: listedCounts(rows),
    rejected: reasons(rows.flatMap(row => row.reason ? [{ row, reason: row.reason }] : [])),
    notes: reasons(rows.flatMap(row => [...new Set(row.warnings)].map(reason => ({ row, reason })))),
    tags: tagCounts(written.map(row => JSON.parse(row.values.source_tags_json || '[]') as string[])),
    columns: normalized.columns.map(file => headerIsPerson(file.headers) ? { file: file.name, columns: ['(the first line is a person, not column names)'], used: {} }
      : { file: file.name, columns: file.headers, used: Object.fromEntries(Object.entries(file.mapping).filter(([, header]) => header)) }),
  };
  return { review, plan, effects, rows, proof };
}
export type AgentReview = Awaited<ReturnType<typeof reviewAgentFiles>>;
