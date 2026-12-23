import {unchangedReasons} from './mailchimp-unchanged';
import {extrasOf} from './source-extras';
import {heldRows} from '../audience/import-held';
import {optOutRows} from '../audience/import-opt-out-lines';
import {restrictiveRank} from '../audience/import-normalize';
import type {AudienceSnapshot} from '../audience/import-types';
import type {ImportPlan} from '@/vendor/base/import-kit/src/types';
import type {NormalizedImportRow} from '../audience/import-normalize';
import {attestationStatements,type PlannedAttestation} from './incumbent-attestation';
export function csvCounts(plan:ImportPlan) {
  const effects=plan.entries.flatMap(entry=>entry.effects), held=heldRows(plan);
  // An opt-out-only line counts toward the restrictions it restores, never as a contact.
  const statuses=[...effects.map(effect=>{const c=(effect.value as unknown as AudienceSnapshot).tables.contacts[0];return restrictiveRank[String(c.sms_status)]>restrictiveRank[String(c.email_status)]?c.sms_status:c.email_status;}),...held.map(row=>restrictiveRank[row.smsStatus]>restrictiveRank[row.status]?row.smsStatus:row.status),...optOutRows(plan).map(row=>row.status)];
  const unchanged=plan.entries.filter(entry=>Object.values(unchangedReasons).includes((entry.source.payload as unknown as NormalizedImportRow).skipped??'')).length;
  return {...plan.counts,...(unchanged?{unchanged}:{}),created:effects.filter(effect=>!effect.expectedRevision).length,updated:effects.filter(effect=>effect.expectedRevision).length+held.length,
    unsubscribed:statuses.filter(status=>status==='unsubscribed').length,suppressed:statuses.filter(status=>status==='suppressed').length};
}

const exportTimeReasons=['source-export-creation-time-missing','source-evidence-time-in-future'];
export function csvReview(plan:ImportPlan){
  const rows=plan.entries.map(e=>e.source.payload as unknown as NormalizedImportRow),records=rows.flatMap(r=>r.sourceAttestation?[r.sourceAttestation]:[]);
  const evidenceKinds:Record<string,number>={};
  for(const entry of plan.entries){const row=entry.source.payload as unknown as NormalizedImportRow;const subscribed=entry.effects.length&&row.status==='subscribed';const kind=entry.rejection?'rejected':subscribed?(row.incumbent?'incumbent-held':'confirmed'):'none';evidenceKinds[kind]=(evidenceKinds[kind]??0)+1;}
  // Affirmed answers cover nobody when the time of the export is missing or has not happened yet.
  const unusable=(record:PlannedAttestation)=>{
    const file=rows.find(row=>row.sourceAttestation===record)!.file;
    return rows.filter(row=>row.file===file).flatMap(row=>row.warnings).find(reason=>exportTimeReasons.includes(reason));
  };
  const stopsMail=rows.filter(row=>row.stopsMail).length;
  return {attestationSources:records.map(record=>({sourceKey:record.sourceKey,sourceName:record.sourceName,accepted:record.accepted,reason:record.reason??unusable(record)})),evidenceKinds,...(stopsMail?{stopsMail}:{})};
}
export async function recordCsvAttestations(db:D1Database,plan:ImportPlan,operator:{id:string;role:string},request:Request,local:boolean){
  const records:PlannedAttestation[]=[],covered:Record<string,number>={};
  for(const entry of plan.entries){const row=entry.source.payload as unknown as NormalizedImportRow;if(row.sourceAttestation)records.push(row.sourceAttestation);if(row.incumbent&&entry.effects.length&&!entry.rejection)covered[row.incumbent.id]=(covered[row.incumbent.id]??0)+1;}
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
  const outcomes=plan.entries.map(entry=>{
    const row=entry.source.payload as unknown as NormalizedImportRow;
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
