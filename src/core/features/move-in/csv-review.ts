import {unchangedReasons} from './mailchimp-unchanged';
import {extrasOf} from './source-extras';
import {heldRows} from '../audience/import-held';
import {optOutRows} from '../audience/import-opt-out-lines';
import {restrictiveRank} from '../audience/import-normalize';
import type {AudienceSnapshot} from '../audience/import-types';
import type {ImportPlan} from '@/vendor/base/import-kit/src/types';
import {canonicalJson} from '@/vendor/base/import-kit/src/d1/index';
import type {NormalizedImportRow} from '../audience/import-normalize';
import {ownerWord} from './owner-word';
import {attestationStatements,type PlannedAttestation} from './incumbent-attestation';
import {plainPreset} from './incumbent-policy';

/** One effect per address. A duplicate can show what its file says, but it cannot
 * claim permission which the winning row withholds. */
function reviewedRows(plan:ImportPlan) {
  const rows = plan.entries.map(entry => entry.source.payload as unknown as NormalizedImportRow);
  const plain = new Set(rows.filter(row => row.sourceAttestation?.provider === plainPreset).map(row => row.file));
  const written = new Map<string, string>();
  if (plain.size) rows.forEach((row, index) => {
    if (row.email && (plan.entries[index].effects.length || row.held)) written.set(row.email, row.status);
  });
  return rows.map((row, index) => {
    if (!plain.has(row.file)) return row;
    const { values } = row;
    const applied = plan.entries[index].effects.length > 0;
    const status = row.reason ? row.status : written.get(row.email) ?? row.status;
    return {
      ...row, status, emailEvidence: applied ? row.emailEvidence : undefined,
      originalEmail: {
        status: values.source_status, method: values.capture_method, occurredAt: values.occurred_at,
        confirmedAt: values.confirmed_at, wording: values.consent_text, version: values.consent_version,
        brand: values.brand_or_legal_sender, category: values.message_category,
        frequency: values.frequency_disclosure, jurisdiction: values.destination_jurisdiction,
      },
    };
  });
}

/** Both human reviews show the same evidence, without returning the full source ledger. */
export function previewRows(plan:ImportPlan) {
  return reviewedRows(plan).map(({values,ledger,optOuts,...row}) => ({ ...row, ...(optOuts ? {optOut:true} : {}) }));
}
export function csvCounts(plan:ImportPlan) {
  const effects=plan.entries.flatMap(entry=>entry.effects), held=heldRows(plan);
  // An opt-out-only line counts toward the restrictions it restores, never as a contact.
  const statuses=[...effects.map(effect=>{const c=(effect.value as unknown as AudienceSnapshot).tables.contacts[0];return restrictiveRank[String(c.sms_status)]>restrictiveRank[String(c.email_status)]?c.sms_status:c.email_status;}),...held.map(row=>restrictiveRank[row.smsStatus]>restrictiveRank[row.status]?row.smsStatus:row.status),...optOutRows(plan).map(row=>row.status)];
  const unchanged=plan.entries.filter(entry=>Object.values(unchangedReasons).includes((entry.source.payload as unknown as NormalizedImportRow).skipped??'')).length;
  return {...plan.counts,...(unchanged?{unchanged}:{}),created:effects.filter(effect=>!effect.expectedRevision).length,updated:effects.filter(effect=>effect.expectedRevision).length+held.length,
    unsubscribed:statuses.filter(status=>status==='unsubscribed').length,suppressed:statuses.filter(status=>status==='suppressed').length};
}

export function emailEvidenceCounts(plan:ImportPlan) {
  const evidenceKinds:Record<string,number>={};
  for(const entry of plan.entries){
    const row=entry.source.payload as unknown as NormalizedImportRow;
    const subscribed=entry.effects.length&&row.status==='subscribed';
    const kind=entry.rejection?'rejected':subscribed?row.emailEvidence??(row.incumbent?'incumbent-held':'confirmed'):'none';
    evidenceKinds[kind]=(evidenceKinds[kind]??0)+1;
  }
  return evidenceKinds;
}
/** A review made before 0.5.62 could take one opt-in column for the confirmation too, and it is stored as
 * it was read. Such a review is made again. An import that has already started is left to finish. */
export async function checkReadingRules(db:D1Database, plan:ImportPlan) {
  const earlier = plan.entries.some(entry => {
    const row = entry.source.payload as unknown as NormalizedImportRow;
    return entry.effects.length > 0 && row.status === 'subscribed' && !row.ledger && !row.incumbent && !row.emailEvidence && Boolean(row.values.confirmed_at?.trim());
  });
  if (!earlier || await db.prepare('SELECT 1 FROM ik_jobs WHERE operation_key=?1 UNION ALL SELECT 1 FROM ik_d1_streams WHERE operation_key=?1').bind(plan.fingerprint).first()) return;
  throw new Error('This list was previewed before Mango was updated, so nobody was imported. Preview it again: a separate confirmation is now read more strictly.');
}
/** Never present a cached review with a withdrawn owner statement as current permission. */
export async function checkOwnerStatements(db:D1Database, plan:ImportPlan) {
  const expected = new Map(plan.entries.flatMap(entry => {
    const record = (entry.source.payload as unknown as NormalizedImportRow).sourceAttestation;
    return record?.provider === plainPreset && record.accepted ? [[record.id, record] as const] : [];
  }));
  if (!expected.size) return;
  const { results } = await db.prepare('SELECT id,revoked_at,wording_hash,answers_json,scope_json FROM consent_attestations WHERE id IN (SELECT value FROM json_each(?))')
    .bind(JSON.stringify([...expected.keys()])).all<{id:string;revoked_at:number|null;wording_hash:string;answers_json:string;scope_json:string}>();
  for (const saved of results) {
    const record = expected.get(saved.id)!;
    if (saved.revoked_at !== null || saved.wording_hash !== record.wordingHash || saved.answers_json !== canonicalJson(record.answers) || saved.scope_json !== canonicalJson(record.scope))
      throw new Error('An owner statement for this file was withdrawn or changed. Review a current export and its permission before starting another import.');
  }
}
export function csvReview(plan:ImportPlan){
  const rows=plan.entries.map(e=>e.source.payload as unknown as NormalizedImportRow),records=rows.flatMap(r=>r.sourceAttestation?[r.sourceAttestation]:[]);
  const evidenceKinds=emailEvidenceCounts(plan);
  const stopsMail=rows.filter(row=>row.stopsMail).length;
  return {attestationSources:records.flatMap(record=>{
    const {timeProblem,...counts}=ownerWord(rows,rows.find(row=>row.sourceAttestation===record)!.file);
    if(record.requireConfirmation!==undefined && !counts.people && !record.id)return [];
    return [{sourceKey:record.sourceKey,sourceName:record.sourceName,accepted:record.accepted,reason:record.reason??timeProblem,...counts}];
  }),evidenceKinds,...(stopsMail?{stopsMail}:{})};
}
export async function recordCsvAttestations(db:D1Database,plan:ImportPlan,operator:{id:string;role:string},request:Request,local:boolean){
  const records:PlannedAttestation[]=[],covered:Record<string,number>={};
  for(const entry of plan.entries){const row=entry.source.payload as unknown as NormalizedImportRow;if(row.sourceAttestation)records.push(row.sourceAttestation);if(row.incumbent&&row.status==='subscribed'&&entry.effects.length&&!entry.rejection)covered[row.incumbent.id]=(covered[row.incumbent.id]??0)+1;}
  const statements=attestationStatements(db,records,'csv:'+plan.fingerprint,operator,request,local,covered,Date.now());
  if(statements.length)await db.batch(statements);
}
export function csvReconciliation(plan:ImportPlan){
  const summary=csvReview(plan),counts=csvCounts(plan);
  const cell=(value:unknown)=>String(value??'').replaceAll('|','\\|').replace(/[\r\n]+/g,' ');
  const extras=extrasOf(plan);
  const evidence=new Map<string,{timeQuality:string;id:string;total:number}>();
  for(const entry of plan.entries){
    const row=entry.source.payload as unknown as NormalizedImportRow;
    if(entry.rejection||!entry.effects.length||row.status!=='subscribed'||!row.incumbent)continue;
    const {timeQuality,id}=row.incumbent,key=`${timeQuality}:${id}`;
    const prior=evidence.get(key);
    evidence.set(key,{timeQuality,id,total:(prior?.total??0)+1});
  }
  const outcomes=reviewedRows(plan).map((row,index)=>{
    const entry=plan.entries[index];
    const outcome=entry.rejection?'rejected':row.held?'updated':entry.effects.length
      ?(entry.effects[0].expectedRevision?'updated':'created'):row.optOuts?'restriction-only':'skipped';
    return `| ${cell(row.file)} | ${row.row} | ${cell(row.status)} | ${cell(entry.rejection??row.reason??row.warnings.join('; '))} | ${outcome} |`;
  });
  return [
    '# Import reconciliation','','No campaign or flow was scheduled or activated.','',
    '## Reviewed totals','','| Input | Created | Updated | Rejected | Other |',
    '| ---: | ---: | ---: | ---: | ---: |',
    `| ${counts.input} | ${counts.created} | ${counts.updated} | ${counts.rejected} | ${counts.input-counts.created-counts.updated-counts.rejected} |`,'',
    `Suppressed: ${counts.suppressed}. Unsubscribed: ${counts.unsubscribed}.`,'',
    '## Consent evidence','','| Kind | Rows |','| --- | ---: |',
    ...Object.entries(summary.evidenceKinds).map(([kind,total])=>`| ${cell(kind)} | ${total} |`),'',
    ...(evidence.size?['| Incumbent time source | Attestation | Rows |','| --- | --- | ---: |',
      ...[...evidence.values()].map(row=>`| ${cell(row.timeQuality)} | ${cell(row.id)} | ${row.total} |`),'']:[]),
    '## Source attestations','',
    ...summary.attestationSources.map(s=>`${s.sourceName}: ${s.accepted?'affirmed'+(s.reason?`, but ${s.reason}`:''):s.reason??'not affirmed'}`),'',
    '## Source outlines and review snapshots','',...(extras?.notes??[]),
    ...(extras?.segments.map(s=>`${s.name}: ${s.conditions}`)??[]),'',
    '## Templates','',...(extras?.templates.map(t=>`${t.name}: imported through the restricted template-library conversion; unsafe markup is removed and unsupported merge tags remain held for review.`)??[]),'',
    '## Row outcomes','','| File | Row | Status | Reason | Outcome |','| --- | ---: | --- | --- | --- |',...outcomes,
  ].join('\n')+'\n';
}
