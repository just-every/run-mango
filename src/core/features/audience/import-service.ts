import {sourceReplayInput,isBrevoPreset} from '../move-in/brevo-contacts';
import {recordSourceImportCompletion} from '../move-in/brevo-completion';
import {propertyDefinitions} from './properties/read';
import {audiencePropertyColumns} from './properties/columns';
import {profileExportColumns} from './export-profile';
import {reportMangoPropertyColumns} from './properties/import';
import {exportedPropertyColumns} from './import-mapping';
import { apiImageReport } from '../move-in/incumbent-images';
import {applySourceExtras,undoSourceExtras} from '../move-in/source-extras';
import {csvReview,csvCounts,csvReconciliation,recordCsvAttestations,previewRows,checkOwnerStatements,checkReadingRules} from '../move-in/csv-review';
import {asksOwner,csvAttestations,sourceIdentity} from '../move-in/csv-sources';
import type {PlannedAttestation} from '../move-in/incumbent-attestation';
import {settleAgentImport} from './agent-import/settle';
import {agentImportReport,readAgentPlan} from './agent-import/manifest';
import {klaviyoListPreset} from '../move-in/klaviyo-list';
import {isListExport,kitPreset} from '../move-in/kit-contacts';
import {unchangedListRow,unchangedReasons} from '../move-in/mailchimp-unchanged';
// @ts-expect-error Portable Base ESM has no separate declaration for this helper.
import { localCookieName } from '@/vendor/base/operator-auth/http.mjs';
import {audiencePreviewBudget} from './import-query-budget';
import {audienceImportActor,sharedAudienceImport} from './import-authority';
import {createAudienceStream,isAudienceStream,audienceStreamActions} from './import-stream';
import {discardAudiencePlan,mayStart,readAudiencePlan,saveAudiencePlan,withdrawAudiencePlan} from './import-plans';
import {plainPreset,plainVersion,type IncumbentFile} from '../move-in/incumbent-policy';
import {readImportState} from './import-state';
import {useHeldSpelling} from './import-address';
import { Buffer } from 'node:buffer';
import { activityStatement } from '../auth/activity-record';
import { cancelD1ImportStaging, canonicalJson, planD1Import, createD1ImportJob, applyD1ImportBatches, resumeD1Import, readD1ImportJob, type D1ImportContext } from '@/vendor/base/import-kit/src/d1/index';
import type { SourceBundle, ImportPlan, TargetEffect, Json } from '@/vendor/base/import-kit/src/types';
import { hashToken } from '@/vendor/base/operator-auth/crypto.mjs';
import { sha256 } from '@/core/shared/ids';
import type { Platform } from '@/core/shared/platform';
import { normalizeImport, restrictiveRank } from './import-normalize';
import { createAudienceImportTarget, validateSnapshot } from './import-target';
import { importSnapshot } from './import-snapshot';
import { heldRows, heldStatus } from './import-held';
import { applyStartRestrictions } from './import-start';
import { optOutCsvRow, optOutLines, optOutRows } from './import-opt-out-lines';
import { heldContacts, holdReason, unfinished } from './import-hold';
import { importMethod, readListed } from './listed-elsewhere';
import { abandonImport, abandoning, abandonments } from './import-abandon';
import { undoImport } from './import-undo';
import { encodeCsv } from './csv';
import { portableAudienceSnapshot } from './import-export';
import type { AudienceSnapshot, ImportInput } from './import-types';

const planned=holdReason.running;
const singleJobRows=100;

export async function audienceImportContext(platform: Platform, principalId: string, request: Request): Promise<D1ImportContext> {
  const name = platform.config.local === true ? localCookieName('operator_session_local', request.url) : '__Host-operator_session';
  const cookies=(request.headers.get('cookie') ?? '').split(';').map(value=>value.trim());
  const names=[name];
  const selected=names.map(cookieName=>cookies.find(value=>value.startsWith(`${cookieName}=`))).find(Boolean);
  const token=selected?.slice(selected.indexOf('=')+1) ?? '';
  const tokenHash = await hashToken(platform.config.sessionSigningKey, 'session', token);
  return { destination:'mango',namespace:'mango-audience-v1',mappingVersion:'mango-audience-v1',batchSize:10,maxBatches:1,
    storage:{database:platform.database.$client,targets:createAudienceImportTarget(platform.config.contactHashSalt)},
    authorization:{principalId,predicate:()=>({sql:`EXISTS(SELECT 1 FROM oa_sessions s JOIN oa_operators o ON o.id=s.operator_id WHERE s.token_hash=? AND o.id=? AND o.status='active' AND s.operator_version=o.version AND s.revoked_at IS NULL AND s.expires_at>CAST(ROUND((julianday('now')-2440587.5)*86400000) AS INTEGER))`,params:[tokenHash,principalId]})},
  };
}
// A stream shares its ID with its first page's job, whose key names only that page: the stream's own key wins.
const importKey='SELECT operation_key FROM ik_d1_streams WHERE id=? UNION ALL SELECT operation_key FROM ik_jobs WHERE id=?';
export function createAudienceImportService(platform: Platform) {
  const db = platform.database.$client;
  const planOf=async(id:string)=>{
    const key=(await db.prepare(importKey).bind(id,id).first<{operation_key:string}>())?.operation_key;
    return {key,stored:key?await db.prepare('SELECT fingerprint,plan_json FROM audience_import_plans WHERE fingerprint=?').bind(key).first<{fingerprint:string;plan_json:string}>():null};
  };
  // The owner may finish, abandon or take back an agent's import on the Import page: its files go either way.
  // The key of the owner's own import names no agent's plan, so this leaves that import alone.
  const settleAgents=async(job:{state:string},key?:string)=>{
    if(key&&['completed','undone','rolled_back'].includes(job.state))await settleAgentImport(db,key,job.state==='completed'?'applied':'undone');
  };
  const abandon=async(id:string,context:D1ImportContext)=>{
    const job=await abandonImport(db,platform.config.contactHashSalt,id,context);
    await settleAgents(job,(await planOf(id)).key);
    return job;
  };
  // An archive's contacts are continued and undone with the archive, never as a separate CSV import.
  const finish=async<T extends {id:string;state:string}>(job:T,context:D1ImportContext,plan?:ImportPlan)=>{
    if(!['completed','undone','rolled_back'].includes(job.state))return job;
    let fingerprint=plan?.fingerprint;
    if(!plan){
      const {key,stored}=await planOf(job.id);
      fingerprint=key;
      await settleAgents(job,key);
      if(stored&&JSON.parse(stored.plan_json).hasSourceExtras===true)plan=await readAudiencePlan(db,stored);
    }
    if(plan){if(job.state==='completed')await applySourceExtras(platform,plan,context.authorization.principalId);else await undoSourceExtras(platform,plan);}
    if(job.state==='completed'&&fingerprint)await recordSourceImportCompletion(db,fingerprint,job.id,audienceImportActor(context));
    return job;
  };
  const notArchive=async(id:string)=>{if(await db.prepare('SELECT 1 FROM move_in_archives WHERE audience_stream=?').bind(id).first())throw new Error('This import belongs to an archive move-in. Continue or undo it from the archive.');};
  return {
    /** Everything Preview shows, computed with reads only. */
    /** A contact that another import still attributes, after that import was undone or the
     * contact changed since, keeps everything Mango holds; only an unsubscribed or suppressed
     * row still applies its opt-out to it. archive: a contact that existed before an archive
     * move-in keeps its name (the exported name stays in the import observation). */
    async review(input: ImportInput, context: D1ImportContext, previewDb: D1Database = db, options: {archive?: boolean;incumbentSources?:Record<string,IncumbentFile>} = {}) {
      const {normalized,effects,source,now}=await this.readRows(input,context,previewDb,options);
      const plan = await planD1Import(source,{version:context.mappingVersion,map:record=>{
        const row=record.payload as unknown as typeof normalized.rows[number];
        return {effects:effects.has(record.sourceId)?[effects.get(record.sourceId)!]:[],...(row.reason?{rejection:row.reason}:{})};
      }},{...context,storage:{...context.storage,database:previewDb}});
      return {normalized,effects,source,plan,now};
    },
    /** What each row would do, before it is planned as one reviewed import. */
    async readRows(input: ImportInput, context: D1ImportContext, previewDb: D1Database = db, options: {archive?: boolean;incumbentSources?:Record<string,IncumbentFile>;agent?:{planId:string;proof:PlannedAttestation[]}} = {}) {
      // agent: files an agent sent through the agent door. The owner's answers cover every one of them.
      const csvProof=options.agent?.proof??(options.incumbentSources?[]:await csvAttestations(input,previewDb));
      const csvSources=Object.fromEntries(input.files.filter(asksOwner).flatMap(file=>{const id=sourceIdentity(file.preset,file.name),record=csvProof.find(r=>r.sourceKey===id.sourceKey);return record?[[file.name,{...record,exportCreatedAt:record.exportCreatedAt}]]:[];}));
      const incumbentSources=options.incumbentSources??csvSources;
      const normalized = normalizeImport(input,incumbentSources,options.agent&&new Set(input.files.filter(file=>csvProof.some(record=>record.accepted&&record.sourceKey===sourceIdentity(file.preset,file.name).sourceKey)).map(file=>file.name)));
      await useHeldSpelling(previewDb,normalized.rows,platform.config.contactHashSalt);
      const brevoFiles = new Set(input.files.filter(file => isBrevoPreset(file.preset)).map(file => file.name));
      if(input.sourceExtras&&normalized.rows.length)normalized.rows[0].sourceExtras=input.sourceExtras;
      for(const proof of csvProof){const file=input.files.find(f=>sourceIdentity(f.preset,f.name).sourceKey===proof.sourceKey);const row=normalized.rows.find(r=>r.file===file?.name);if(row)row.sourceAttestation=proof;}
      const effects = new Map<string,TargetEffect>(); const now = Date.now();
      // One native effect per canonical identity, across every file. All restrictive
      // rows are handled before any sendable row, including between resume calls.
      const winners = new Map<string,typeof normalized.rows[number]>();
      const listFiles=new Map(input.files.filter(file=>isListExport(file.preset)).map(file=>[file.name,file.preset]));
      // A list export's phone is a profile field people share, not an identity: a clash must not lose the person or their opt-out.
      const leavePhone=(rows:Array<typeof normalized.rows[number]>,why='This phone number is not used by this contact alone')=>{
        if(!rows.every(row=>listFiles.has(row.file)))return false;
        for(const row of rows){row.phone='';row.warnings.push(`${why}; it stays a profile field only.`);}
        return true;
      };
      for (const row of normalized.rows.filter(row=>!row.reason&&!row.optOuts)) {
        if(row.ledger){try{validateSnapshot(row.ledger);}catch(error){row.reason=error instanceof Error?error.message:'Invalid audience ledger.';continue;}}
        const key=row.email || row.phone || String(row.ledger?.tables.contact_phones[0]?.phone_e164);
        const previous = winners.get(key);
        if(previous && previous.phone !== row.phone && !leavePhone([previous,row])){previous.reason=row.reason='Duplicate identity has conflicting phone/email assignments. Resolve the identities explicitly.';continue;}
        // Name completeness is independent of which row supplies the restrictive status.
        // Carry it forward as each duplicate arrives, including three or more files.
        if(previous){const name=previous.displayName.trim().length>=row.displayName.trim().length?previous.displayName:row.displayName;previous.sourceDisplayName??=previous.displayName;row.sourceDisplayName=row.displayName;previous.displayName=row.displayName=name;}
        if(previous && restrictiveRank[row.smsStatus]>restrictiveRank[previous.smsStatus]){previous.smsStatus=row.smsStatus;previous.values={...previous.values,...Object.fromEntries(Object.entries(row.values).filter(([key])=>key.startsWith('sms_')))};}
        if(previous && restrictiveRank[previous.smsStatus]>restrictiveRank[row.smsStatus]){row.smsStatus=previous.smsStatus;row.values={...row.values,...Object.fromEntries(Object.entries(previous.values).filter(([key])=>key.startsWith('sms_')))};}
        if(previous?.optedOut||row.optedOut&&previous)previous.optedOut=row.optedOut=[...new Set([...(previous.optedOut??[]),...(row.optedOut??[])])];
        const replacesPrevious = !previous || restrictiveRank[row.status] > restrictiveRank[previous.status] || row.status === previous.status && previous.unconfirmed?.email && !row.unconfirmed?.email;
        const duplicate = replacesPrevious ? previous : row;
        if (duplicate && brevoFiles.has(duplicate.file)) {
          duplicate.warnings.push('Brevo attributes from this duplicate row were kept in the source CSV only.');
        }
        if (replacesPrevious) winners.set(key,row);
      }
      const phoneRows=new Map<string,typeof normalized.rows[number]>();
      for(const row of winners.values())if(row.phone){const other=phoneRows.get(row.phone);if(other&&other.email!==row.email){if(!leavePhone([row]))other.reason=row.reason='Phone appears with different email identities. Resolve the identities explicitly.';}else phoneRows.set(row.phone,row);}
      normalized.rows.sort((a,b)=>restrictiveRank[b.status]-restrictiveRank[a.status]);
      const artifacts = await Promise.all(input.files.map(async file=>({name:file.name,sha256:await sha256(file.csv),size:new TextEncoder().encode(file.csv).length,original:{status:'available' as const,base64:Buffer.from(file.csv,'utf8').toString('base64')}})));
      const state=await readImportState(previewDb,[...winners.values()],platform.config.contactHashSalt,context.destination);
      for(const source of Object.values(incumbentSources))if(source.accepted)state.activeAttestations.add(source.id);
      const held=await heldContacts(previewDb,context.destination,state);
      // A contact an unfinished import has planned but not written yet is that import's to create.
      // Only an import that has written rows counts: a refused Start wrote nothing and holds nothing.
      const unwritten=[...winners.keys()].filter(identity=>!state.byIdentity.has(identity));
      const plannedIdentities=new Set(unwritten.length?(await previewDb.prepare(`SELECT DISTINCT c.email FROM (${['audience_import_plan_contacts','agent_import_plan_contacts'].map(table=>`SELECT fingerprint,email FROM ${table} WHERE contact_id<>'' AND email IN (SELECT value FROM json_each(?1))`).join(' UNION ALL ')}) c
        WHERE EXISTS(SELECT 1 FROM ik_jobs j WHERE j.destination=?2 AND j.state IN (SELECT value FROM json_each(?3)) AND ((j.operation_key=c.fingerprint AND j.checkpoint>0)
          OR j.id IN (SELECT p.job_id FROM ik_d1_stream_pages p JOIN ik_d1_streams s ON s.id=p.stream_id WHERE s.operation_key=c.fingerprint
            AND EXISTS(SELECT 1 FROM ik_d1_stream_pages q JOIN ik_jobs k ON k.id=q.job_id WHERE q.stream_id=s.id AND k.checkpoint>0))))`)
        .bind(JSON.stringify(unwritten),context.destination,JSON.stringify(unfinished)).all<{email:string}>()).results.map(row=>row.email):[]);
      const methods=new Map(input.files.map(file=>[file.name,importMethod(file.preset)]));
      const elsewhere=await readListed(previewDb as unknown as D1Database,state,[...winners.values()].filter(row=>!row.reason),platform.config.contactHashSalt,now,methods,file=>incumbentSources[file]?.exportCreatedAt);
      const source: SourceBundle = {records:[],artifacts,diagnostics:[]};
      const klaviyoFiles = new Set(input.files.filter(file => file.preset === klaviyoListPreset).map(file => file.name));
      // A later export often holds one file unchanged beside files that did change. Each reviewed set of
      // files, scope and answers names its own rows, so that file never collides with its earlier import.
      const {attestations:_nonces,...reviewed}=sourceReplayInput(input,normalized.columns,sourceIdentity);
      const plain = input.files.some(file => file.preset === plainPreset);
      const origin=options.agent?.planId??input.origin??(listFiles.size||plain?await sha256(canonicalJson({...reviewed,files:(plain?reviewed:input).files.map(({csv:_csv,...file},index)=>({...file,sha256:artifacts[index].sha256})),answers:(input.attestations??[]).map(({nonce:_nonce,...answer})=>answer)})):undefined);
      for (const [index,row] of normalized.rows.entries()) {
        const sourceId = `${origin?`${origin}:`:''}${artifacts.find(artifact=>artifact.name===row.file)!.sha256}:${index}:${row.file}:${row.row}`;
        // An opt-out-only line takes no contact effect: the import writes it when it starts (import-start).
        if (row.optOuts) row.warnings.push('An opt-out for an address no contact holds: it is restored before any contact is written and stays when the import is undone.');
        else if (!row.reason && winners.get(row.email || row.phone || String(row.ledger?.tables.contact_phones[0]?.phone_e164))===row) {
          const emailContact=state.byIdentity.get(row.email),phoneContact=row.phone&&row.email?state.byIdentity.get(row.phone):undefined;
          if(phoneContact&&phoneContact!==emailContact)leavePhone([row]);
          else if(row.phone&&emailContact&&!phoneContact&&state.snapshots.get(emailContact)?.tables.contact_phones.length)leavePhone([row],'This contact has a different phone number in Mango');
          const destination=row.email||row.phone;
          const contactId=state.byIdentity.get(destination) ?? state.byIdentity.get(row.phone) ?? null, holder=contactId?held.get(contactId):plannedIdentities.has(destination)?planned:undefined;
          const heard=elsewhere.get(row);if(heard?.listed)row.listed=heard.listed;
          // An earlier import that is done still holds the contact: the file's word on them is kept beside it (import-start).
          const note=()=>{if(contactId&&(holder===holdReason.changed||holder===holdReason.restricted))row.noted={contactId,method:methods.get(row.file)!};};
          if(heard?.news)note();
          const emailOwner=state.byIdentity.get(row.email),phoneOwner=state.byIdentity.get(row.phone);
          if(emailOwner&&phoneOwner&&emailOwner!==phoneOwner){row.reason='Email and phone belong to different contacts. Resolve the identities explicitly.';}
          else if(holder&&Math.max(restrictiveRank[row.status],restrictiveRank[row.smsStatus])>=restrictiveRank.unsubscribed){
            if(row.email)row.status=heldStatus(state,contactId,row.status,await sha256(`${platform.config.contactHashSalt}:${row.email}`));
            if(row.phone)row.smsStatus=heldStatus(state,contactId,row.smsStatus,await sha256(`${platform.config.contactHashSalt}:${row.phone}`),'sms');
            row.held={contactId,reason:`${holder}; its ${row.status==='suppressed'?'suppression':'opt-out'} is applied and its other details are left ${contactId?'as they are now':'to that import'}.`};
            row.warnings.push(row.held.reason);
            if(row.email)note();
          }
          else if(heard?.outdated&&restrictiveRank[row.smsStatus]<restrictiveRank.unsubscribed){row.skipped='This file was made before Mango recorded that this person left, so it changes nothing about them.';row.warnings.push(row.skipped);}
          else if(holder){row.skipped=`${holder}; left ${contactId?'as it is now':'to that import'}.`;row.warnings.push(row.skipped);}
          else if(contactId&&!heard?.news&&!input.origin&&listFiles.has(row.file)&&unchangedListRow(state,contactId,row,input.consent??{})){row.skipped=unchangedReasons[listFiles.get(row.file)===kitPreset?'kit':'mailchimp'];row.warnings.push(row.skipped);}
          else try {
            const native = await importSnapshot(state,row,input,platform.config.contactHashSalt,now,sourceId,options.archive===true,methods.get(row.file));
            reportMangoPropertyColumns(row,state.definitions);
            row.status=native.status;
            if(row.email&&['non-subscribed','pending'].includes(row.status)&&contactId&&state.snapshots.get(contactId)?.tables.contacts[0].email_status==='subscribed')row.stopsMail=true;
            if(native.kept)row.warnings.push(native.kept);
            const current=state.targets.get(native.id);
            effects.set(sourceId,{targetKind:'contact',targetId:native.id,value:native.snapshot as unknown as Json,...(current?{expectedRevision:current.revision}:{})});
          } catch(error) { row.reason=error instanceof Error ? error.message : 'Invalid audience row.'; }
        } else if (!row.reason) {
          row.warnings.push('Duplicate destination combined with its most restrictive channel statuses in this import.');
          if (klaviyoFiles.has(row.file)) row.warnings.push('Profile fields from this duplicate row were retained in the source file only.');
        }
        source.records.push({namespace:context.namespace,kind:'contact',sourceId,payload:row as unknown as Json,payloadHash:await sha256(canonicalJson(row)),artifactHash:artifacts.find(artifact=>artifact.name===row.file)!.sha256,location:{artifact:row.file,row:row.row}});
      }
      return {normalized,effects,source,now};
    },
    async preview(input: ImportInput, context: D1ImportContext, options: {archive?: boolean;incumbentSources?:Record<string,IncumbentFile>} = {}) {
      const budget = audiencePreviewBudget(db);
      const previewDb = budget.db;
      // Review normalizes first, so an over-cap or malformed input is refused before any query.
      const {normalized,effects,source,plan,now}=await this.review(input,context,previewDb,options);
      // Preserve released cache keys for ordinary imports. Only mapped property
      // semantics affect a typed review; labels and unrelated definitions do not.
      const mappedKeys=new Set(normalized.columns.flatMap(file=>Object.entries(file.mapping).filter(([key,header])=>key.startsWith('property:')&&header).map(([key])=>key.slice(9))));
      const definitions=mappedKeys.size?(await propertyDefinitions(previewDb)).filter(d=>mappedKeys.has(d.key)).map(({key,type,options})=>({key,type,options})).sort((a,b)=>a.key.localeCompare(b.key)):undefined;
      // Uploading the same Klaviyo CSV again gives its form a fresh nonce. The
      // contents, mapping, scope and answers still identify the same review.
      const klaviyoKeys = new Set(input.files.filter(file => file.preset === klaviyoListPreset)
        .map(file => sourceIdentity(file.preset, file.name).sourceKey));
      const replayInput = sourceReplayInput(input, normalized.columns, sourceIdentity);
      const reviewInput = klaviyoKeys.size && replayInput.attestations ? {
        ...replayInput,
        attestations: replayInput.attestations.map(choice => {
          if (!klaviyoKeys.has(choice.sourceKey) || !('nonce' in choice)) return choice;
          const { nonce, ...answer } = choice;
          return answer;
        }),
      } : replayInput;
      const sourceDigest=await sha256(canonicalJson({input:reviewInput,incumbentSources:options.incumbentSources??null,
        ...(input.files.some(file=>file.preset===plainPreset)?{plainVersion}:{}),...(definitions?{propertyDefinitions:definitions}:{})}));
      const preview=(retained:ImportPlan)=>{
        const rows=previewRows(retained);
        return {...csvReview(retained),fingerprint:retained.fingerprint,counts:csvCounts(retained),columns:normalized.columns,rows,warnings:rows.flatMap(row=>row.warnings)};
      };
      const existing=await previewDb.prepare('SELECT fingerprint,plan_json FROM audience_import_plans WHERE source_digest=? AND principal_id=?').bind(sourceDigest,context.authorization.principalId).first<{fingerprint:string;plan_json:string}>();
      if(existing){
        // Reuse a review while every row still targets the same contact revision, or
        // once an import has started from it. Otherwise the audience changed since
        // this unused review (for example a signup created one of its contacts).
        const cached=await readAudiencePlan(previewDb,existing);
        const target=(effect?:TargetEffect)=>effect?(effect.expectedRevision===undefined?'new':`${effect.targetId}@${effect.expectedRevision}`):'none';
        const current=cached.entries.length===source.records.length&&cached.entries.every(entry=>target(entry.effects[0])===target(effects.get(entry.source.sourceId)));
        // A review whose import was abandoned or undone stays with that import; the same file is reviewed afresh.
        const users=await previewDb.prepare("SELECT j.state FROM ik_jobs j WHERE j.destination=? AND j.principal_id=? AND (j.operation_key=? OR j.id IN (SELECT p.job_id FROM ik_d1_stream_pages p JOIN ik_d1_streams s ON s.id=p.stream_id WHERE s.destination=? AND s.principal_id=? AND s.operation_key=?))").bind(context.destination,context.authorization.principalId,existing.fingerprint,context.destination,context.authorization.principalId,existing.fingerprint).all<{state:string}>();
        const used=users.results.length>0,reversed=used&&users.results.every(row=>['rolled_back','undone'].includes(row.state));
        if(reversed)await previewDb.prepare("UPDATE audience_import_plans SET source_digest=source_digest||':reversed:'||fingerprint WHERE fingerprint=?").bind(existing.fingerprint).run();
        else if(current||used){
          await checkOwnerStatements(previewDb, cached);
          return preview(cached);
        }
        else await discardAudiencePlan(previewDb,existing.fingerprint);
      }
      await saveAudiencePlan(previewDb,plan,context.authorization.principalId,sourceDigest,now,budget);
      const saved=await previewDb.prepare('SELECT fingerprint,plan_json FROM audience_import_plans WHERE source_digest=? AND principal_id=?').bind(sourceDigest,context.authorization.principalId).first<{fingerprint:string;plan_json:string}>();
      return preview(await readAudiencePlan(previewDb,saved!));
    },
    async create(fingerprint: string, context: D1ImportContext, actor?:{operator:{id:string;role:string};request:Request}) {
      const row=await db.prepare('SELECT fingerprint,plan_json FROM audience_import_plans WHERE fingerprint=? AND principal_id=?').bind(fingerprint,context.authorization.principalId).first<{fingerprint:string;plan_json:string}>();
      if(!row) throw new Error('Review this import before applying it.');
      const plan=await readAudiencePlan(db,row);
      context=mayStart(context,fingerprint);
      await checkReadingRules(db, plan);
      await checkOwnerStatements(db, plan);
      if(plan.entries.some(e=>(e.source.payload as unknown as {sourceAttestation?:unknown}).sourceAttestation)){if(!actor)throw new Error('Source attestation requires the applying operator.');await recordCsvAttestations(db,plan,actor.operator,actor.request,platform.config.local===true);}
      await applyStartRestrictions(db,platform.config.contactHashSalt,plan);
      // One job rereads its whole plan for every ten contacts, so its time grows with the square of
      // the file. A larger file is written as a stream of small pages; a job already begun stays one.
      const begun=<T>(start:Promise<T>)=>start.catch(async error=>{throw await db.prepare('SELECT 1 FROM audience_import_plans WHERE fingerprint=?').bind(fingerprint).first()?error:new Error('This import was withdrawn before it started, so nobody was imported.');});
      if(plan.entries.length>singleJobRows&&!await db.prepare('SELECT 1 FROM ik_jobs WHERE destination=? AND principal_id=? AND operation_key=?').bind(context.destination,context.authorization.principalId,fingerprint).first())return finish(await begun(createAudienceStream(plan,context)),context,plan);
      const reviewed={...context,reviewedFingerprint:fingerprint,operationKey:fingerprint};
      const job=await begun(createD1ImportJob(plan,reviewed));
      return finish(await applyD1ImportBatches(job,reviewed),context,plan);
    },
    /** The person who reviewed an import takes it back before it starts. */
    async withdraw(fingerprint:string,context:D1ImportContext){
      const principalId=context.authorization.principalId;
      const done=await withdrawAudiencePlan(db,fingerprint,principalId,activityStatement(db,{key:crypto.randomUUID(),action:'import.withdrawn',entityType:'audience-import',entityId:fingerprint,actorId:principalId}));
      // What a start that was cut off had laid ready goes too.
      if(done)await cancelD1ImportStaging(fingerprint,context);
      return done;
    },
    report:async(id:string,input:D1ImportContext)=>{
      const context=await sharedAudienceImport(id,input);
      if(await isAudienceStream(id,context))await audienceStreamActions.read(id,context);else await readD1ImportJob(id,context);
      const {key,stored}=await planOf(id);
      if(!stored){
        const agents=key?await readAgentPlan(db,context.authorization.principalId,key):undefined;
        if(agents)return agentImportReport(agents);
        throw new Error('The reviewed source is no longer held.');
      }
      const plan = await readAudiencePlan(db,stored);
      return csvReconciliation(plan)+'\n'+await apiImageReport(db,'csv:'+plan.fingerprint);
    },
    read:async(id:string,input:D1ImportContext)=>{
      const context=await sharedAudienceImport(id,input);
      return await isAudienceStream(id,context)?audienceStreamActions.read(id,context):readD1ImportJob(id,context);
    },
    resume:async(id:string,context:D1ImportContext)=>{
      context=await sharedAudienceImport(id,context);
      await notArchive(id);
      if(await abandoning(db,id))return abandon(id,context);
      const stream=await isAudienceStream(id,context);
      // An undo continues through Undo's own steps, never the kit's plain resume.
      if((stream?await audienceStreamActions.read(id,context):await readD1ImportJob(id,context)).state==='undoing')return undoImport(db,platform.config.contactHashSalt,id,context);
      return finish(await (stream?audienceStreamActions.resume(id,context):resumeD1Import(id,context)),context);
    },
    undo:async(id:string,context:D1ImportContext)=>{await notArchive(id);const shared=await sharedAudienceImport(id,context);return finish(await undoImport(db,platform.config.contactHashSalt,id,shared),shared);},
    abandon:async(id:string,context:D1ImportContext)=>{await notArchive(id);return abandon(id,await sharedAudienceImport(id,context));},
    abandonments:(ids:string[])=>abandonments(db,ids),
    async jobs() {
      // A stream is published with its page jobs, so it lists at their position.
      return (await db.prepare("SELECT id FROM (SELECT s.id,(SELECT min(j.rowid) FROM ik_d1_stream_pages p JOIN ik_jobs j ON j.id=p.job_id WHERE p.stream_id=s.id) AS position FROM ik_d1_streams s WHERE s.destination='mango' AND NOT EXISTS(SELECT 1 FROM move_in_archives a WHERE a.audience_stream=s.id) UNION ALL SELECT id,rowid FROM ik_jobs WHERE destination='mango' AND NOT EXISTS(SELECT 1 FROM ik_d1_stream_origins o WHERE o.job_id=ik_jobs.id) AND NOT EXISTS(SELECT 1 FROM ik_d1_stream_pages p WHERE p.job_id=ik_jobs.id)) ORDER BY position DESC LIMIT 100").all<{id:string}>()).results;
    },
    async exportCsv() {
      const targets=await createAudienceImportTarget(platform.config.contactHashSalt).list(db,'mango');
      const {propertyColumns:columns = [],propertyValues} = await audiencePropertyColumns(db,targets.map(target=>target.targetId));
      const profile=await profileExportColumns(db,targets.map(target=>target.targetId),columns.map(column=>column.key));
      // Every opt-out and suppression leaves: with its contact, or on a line of its own.
      const carried=new Set(targets.flatMap(target=>(['surviving_opt_outs','contact_suppressions'] as const).flatMap(table=>(target.value as unknown as AudienceSnapshot).tables[table].map(row=>`${table}:${row.id}`))));
      const header=['email','phone','display_name','email_status','sms_status','consent_source','consent_timestamp','consent_method','consent_ip','confirmation_timestamp','confirmation_ip','ledger_json',...columns.map(column=>`Property: ${column.key}`),...profile.header];
      return encodeCsv([header,...await Promise.all(targets.map(async target=>{
        const snapshot=await portableAudienceSnapshot(target.value as unknown as AudienceSnapshot); const contact=snapshot.tables.contacts[0];
        const evidence=snapshot.tables.consent_evidence.filter(row=>row.channel==='email').sort((a,b)=>Number(b.occurred_at)-Number(a.occurred_at))[0];
        const metadata=snapshot.tables.consent_capture_metadata.find(row=>row.id===evidence?.id);
        const link = snapshot.tables.incumbent_consent_links.find(row => row.id === evidence?.id);
        const facts = link ? JSON.parse(String(link.source_facts_json)) : null;
        const method = facts?.EVIDENCE_KIND === 'owner-attested' ? facts.SOURCE_METHOD : evidence?.capture_method;
        return [contact.email,snapshot.tables.contact_phones[0]?.phone_e164,contact.display_name,contact.email_status,contact.sms_status,evidence?.capture_source,evidence?.occurred_at == null ? null : new Date(Number(evidence.occurred_at)).toISOString(),method,metadata?.capture_ip,evidence?.confirmed_at == null ? null : new Date(Number(evidence.confirmed_at)).toISOString(),metadata?.confirmation_ip,canonicalJson(snapshot),...columns.map(column=>propertyValues?.[target.targetId]?.[column.key]),...profile.row(target.targetId)];
      })),...(await optOutLines(db,carried)).map(line=>[...optOutCsvRow(line),...columns.map(()=>''),...profile.header.map(()=>'')])]);
    },
  };
}
