import {canonicalJson,sha256,createD1ImportStream,planD1ImportStream,readD1ImportStream,resumeD1ImportStream,undoD1ImportStream,type D1ImportContext} from '@/vendor/base/import-kit/src/d1/index';
import type {ImportPlan} from '@/vendor/base/import-kit/src/types';

// Large reviewed files use Base's compressed, normalized pages. Mango retains
// the exact reviewed original bytes in audience_import_plan_chunks. Base's
// normalized stream deliberately receives only artifact metadata, not originals.
// agentPlan: an import an agent sent runs under its plan's own id, and its pages name each source row
// by file and number only, so nothing the agent sent stays there beside the contacts it became.
export async function createAudienceStream(plan:ImportPlan,context:D1ImportContext,agentPlan?:string){
  const entries=new Map(plan.entries.map(entry=>[entry.source.sourceId,entry]));
  const records=agentPlan?plan.source.records.map(record=>{const payload={file:record.location!.artifact,row:record.location!.row!};return {...record,payload,payloadHash:sha256(canonicalJson(payload))};}):plan.source.records;
  const source={...plan.source,records,artifacts:plan.source.artifacts.map(({original,...artifact})=>artifact)};
  const stream=await planD1ImportStream(source,{version:context.mappingVersion,map:record=>{
    const entry=entries.get(record.sourceId);
    if(!entry)throw new Error('Reviewed audience source is missing.');
    return {effects:entry.effects,unmapped:entry.unmapped,...(entry.rejection?{rejection:entry.rejection}:{})};
  }},context);
  return createD1ImportStream(stream,{...context,reviewedFingerprint:stream.fingerprint,operationKey:agentPlan??plan.fingerprint});
}
export async function isAudienceStream(id:string,context:D1ImportContext){
  return Boolean(await context.storage.database.prepare('SELECT id FROM ik_d1_streams WHERE id=?').bind(id).first());
}
export const audienceStreamActions={read:readD1ImportStream,resume:resumeD1ImportStream,undo:undoD1ImportStream};
