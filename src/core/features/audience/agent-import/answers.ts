import { z } from 'zod';
import { agentAttestations } from '../../move-in/csv-sources';
import { attestationStatements } from '../../move-in/incumbent-attestation';
import { attestationKeys, attestationsSchema, attestationWording, plainPreset, type AttestationScope } from '../../move-in/incumbent-policy';
import type { NormalizedImportRow } from '../import-normalize';
import { onlyIfWritten, unsettled, type AgentPlan, type ConsentGroup, type OwnerAnswers } from './manifest';
import type { AgentReview } from './review';

/** What the statements are about. The owner types these on the Import page; its labels are the same. */
export const scopeQuestions = {
  brandOrLegalSender: 'Brand or legal sender', messageCategory: 'Message category', frequencyDisclosure: 'Disclosed frequency',
  destinationJurisdiction: 'Destination jurisdiction', consentVersion: 'Consent version', consentText: 'Original consent text',
} satisfies Record<keyof AttestationScope, string>;
const text = z.string().trim().max(5000);
export const answersSchema = z.object({
  consent: z.object({ brandOrLegalSender: text, messageCategory: text, frequencyDisclosure: text, destinationJurisdiction: text, consentText: text, consentVersion: text }).strict(),
  attestations: attestationsSchema,
}).strict();

const empty: AttestationScope = { brandOrLegalSender: '', messageCategory: '', frequencyDisclosure: '', destinationJurisdiction: '', consentText: '', consentVersion: '' };

/** The questions of one group, word for word as the owner reads them. */
export function groupQuestions(group: ConsentGroup, answers?: OwnerAnswers) {
  const given = answers?.attestations.find(item => item.sourceKey === group.sourceKey);
  const wording = attestationWording({ ...empty, ...answers?.consent }, group.sourceName.split(' — ')[0], group.sourceKey.startsWith(plainPreset+':'), given?.requireConfirmation);
  return [...attestationKeys.map(key => ({ statement: wording[key], answer: given?.answers[key]?.replace('-', ' ') || 'no answer' })),
    ...(group.undated ? [{ statement: `Export creation time (UTC), with the clock time, such as 2026-01-31 09:00. ${group.undated} ${group.undated === 1 ? 'person has' : 'people have'} no recorded time, so nobody of them is subscribed without it.`, answer: given?.exportCreatedAt ?? 'no answer' }] : [])];
}

export class AnswersRefused extends Error {}

/** The owner's word for the groups a plan names, recorded as Mango records it for the owner's own
 * imports. guard aborts the whole write unless the owner's session still stands. */
export async function saveAnswers(db: D1Database, plan: AgentPlan, input: z.infer<typeof answersSchema>, owner: { id: string; role: string }, request: Request, local: boolean, guard: D1PreparedStatement, now = Date.now()) {
  const groups = new Set(plan.manifest.review.groups.map(group => group.sourceKey));
  if (input.attestations.some(item => !groups.has(item.sourceKey))) throw new AnswersRefused('This plan has no such group.');
  const files = plan.manifest.files.filter(file => groups.has(`${file.preset}:${file.name}`));
  const records = await agentAttestations(files, plan.manifest.content, input, db);
  if (records.some(record => record.reason === 'attestation-record-changed')) throw new AnswersRefused('These answers were already recorded in other words. Answer again.');
  const answers: OwnerAnswers = { ...input, id: crypto.randomUUID(), by: owner.id, at: now };
  // Standalone review is permission for this one waiting import. It ends at start or withdrawal.
  const waiting = plan.manifest.standalone ? ` AND ${unsettled} AND json_extract(plan_json,'$.startedAt') IS NULL AND json_extract(plan_json,'$.chunks') IS NOT NULL`
    : " AND json_extract(plan_json,'$.settled.withdrawnBy') IS NULL";
  await db.batch([guard,
    db.prepare(`UPDATE agent_import_plans SET plan_json=json_set(plan_json,'$.answers',json(?)) WHERE fingerprint=? AND principal_id=?${waiting}`).bind(JSON.stringify(answers), plan.id, owner.id),
    onlyIfWritten(db),
    ...attestationStatements(db, records, 'csv:' + plan.id, owner, request, local, {}, now)]);
  return records.map(record => ({ sourceKey: record.sourceKey, accepted: record.accepted, reason: record.reason }));
}

/** At the start: which import used each answer, and for how many people. */
export function attestationsApplied(db: D1Database, planId: string, { plan, proof }: AgentReview) {
  const covered = new Map<string, number>();
  for (const entry of plan.entries) {
    const row = entry.source.payload as unknown as NormalizedImportRow;
    if (!entry.effects.length || (row.status !== 'subscribed' || row.emailEvidence==='kept') && row.smsStatus !== 'subscribed') continue;
    const id = row.incumbent?.id ?? proof.find(item => item.accepted && item.sourceKey.slice(item.sourceKey.indexOf(':') + 1) === row.file)?.id;
    if (id) covered.set(id, (covered.get(id) ?? 0) + 1);
  }
  return [...covered].map(([id, people]) => db.prepare('UPDATE consent_attestations SET archive_id=?,covered_rows=? WHERE id=?').bind('csv:' + planId, people, id));
}
