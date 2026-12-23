import { open,link,unlink,mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { PortabilityError, readArchive } from '../../src/vendor/base/portability/index.mjs';
import { ledgerReader } from '../../src/vendor/base/portability/ledgers.mjs';

export async function* archiveRecords(path) {
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  const stream=file.createReadStream({autoClose:false});
  try {yield* readArchive(Readable.toWeb(stream));}finally{stream.destroy();await file.close();}
}
/** The archive's own description, before anything is staged from it. */
export async function archiveManifest(path) {
  for await(const record of archiveRecords(path)){if(record.kind==='manifest')return record;break;}
  throw new PortabilityError('manifest_required');
}
/** File custody around Base's service, without another archive format or restore engine. */
export async function transferArchive(service,direction,path,signal,options={}) {
  let id,manifest,closing,file,temporary,status,complete=false;
  try {
    if(direction==='export') {
      await mkdir(dirname(path),{recursive:true,mode:0o700});temporary=path+'.'+randomUUID()+'.partial';file=await open(temporary,'wx',0o600);
      id=await service.exports.create();
      while((await service.exports.advance(id,{maxParts:16})).phase==='building')signal?.throwIfAborted();
      for await(const chunk of await service.exports.download(id)){signal?.throwIfAborted();let offset=0;while(offset<chunk.length)offset+=(await file.write(chunk,offset)).bytesWritten;}
      await file.sync();await file.close();file=undefined;
      for await(const record of archiveRecords(temporary)){if(record.kind==='manifest')manifest=record;else if(record.kind==='closing')closing=record;}
      await link(temporary,path);complete=true;
    } else {
      const history=ledgerReader();
      for await(const record of archiveRecords(path)){signal?.throwIfAborted();history.add(record);}
      for await(const record of archiveRecords(path)) {
        signal?.throwIfAborted();
        if(record.kind==='manifest'){manifest=record;id=await service.imports.create(manifest,undefined,{ledgers:history.ledgers(),acknowledgeUnverifiedSchemaObjects:options.acknowledgeUnverifiedSchemaObjects===true});}
        else if(record.kind==='part')await service.imports.uploadPart(id,record.index,record);
        else closing=record;
      }
      status=await service.imports.finalize(id,{contentHash:closing.contentHash,archiveHash:closing.archiveHash});complete=true;
    }
    return {target:'local',contentHash:closing.contentHash,tables:manifest.tables.map(({name,count})=>({name,count})),objects:manifest.objects.length,payloads:manifest.payloads.length,requiredConfiguration:manifest.requiredConfiguration,exclusions:{tables:manifest.excludedTables,columns:manifest.excludedColumns,configuration:true,transient:['local caches and logs']},...(status?.schemaUnverified?{schemaUnverified:status.schemaUnverified}:{})};
  } finally {
    await file?.close();if(temporary)await unlink(temporary).catch(error=>{if(error.code!=='ENOENT')throw error;});
    if(id&&(direction==='export'||!complete))await (direction==='export'?service.exports:service.imports).abort(id);
  }
}
