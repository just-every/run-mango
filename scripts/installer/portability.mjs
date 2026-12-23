import { createRequire } from 'node:module';
import { join } from 'node:path';
import { readSettings } from '@runeditrun/rer/local-installer';
import { createPortability, PortabilityError } from '../../src/vendor/base/portability/index.mjs';
import { portabilityPolicy } from '../../src/core/features/portability/policy.ts';
import { localBindings } from '../../src/core/platform/local-bindings.ts';
import { localContactHashSalt } from '../../src/core/platform/local-contact-authority.ts';
import { RerError, refuse } from '@runeditrun/rer/errors';
import { archiveManifest, transferArchive } from './transfer-archive.mjs';
import { admitFirstRunRows } from './first-run-archive.mjs';
import { applyLaterDecisions, laterDecisions } from './later-decisions.mjs';
import { retireTransfers } from '../../src/core/features/portability/retire-transfers.ts';
import { platformLedger, restoreMigrations } from './migration-replay.mjs';

// What the person at the terminal can do about a refusal.
const remedies=[
  [/^schema_mismatch/,'This backup’s tables differ from what this version of Mango can restore. Restore it with the code of the version that made it, then update.'],
  [/^private_authority_mismatch/,'This .dev.vars is not the one the backup was made with. Copy the .dev.vars you kept with the backup, then restore again.'],
  [/^(?:target|bucket)_not_empty/,'This copy already holds data, and a restore never overwrites any. Restore into a new empty copy.'],
  [/^erasure_epoch/,'Someone was deleted here after this backup was made, and restoring it would bring them back.'],
  [/^(?:archive_|part_|content_checksum|binary_)/,'The file is damaged or incomplete. Use another copy of it.'],
];
// The detail names a table, column or migration file, never archive data. Anything else is left out.
const refused=error=>{
  const detail=/^[\w.:-]{1,200}$/.test(error.code)?error.code:error.code.split(':')[0];
  const remedy=remedies.find(([code])=>code.test(error.code))?.[1];
  return new RerError('restore_refused',`Mango transfer refused (${detail}).${remedy?` ${remedy}`:''}`,error.status===409?4:1);
};

// Mango supplies its private-authority policy and source-wide erasure floors over the adapted Base engine.
async function run(direction,{root,path,journal,store,signal,operationToken,acknowledgeUnverifiedSchemaObjects}) {
  const env={...process.env,RER_LOCAL_OPERATION:operationToken};
  // Refuse before any write: migrations would otherwise leave a database that setup must then protect.
  const settings=await readSettings(root,{}), vars=localBindings(settings.values);
  if(!vars.SESSION_SIGNING_KEY?.trim())throw refuse('Restore matching private settings before moving Mango data.');
  await store.run('Preparing Mango local resource bindings','pnpm',['run','config:local'],{cwd:root,signal,env});
  const {getPlatformProxy,unstable_splitSqlQuery:split}=createRequire(join(root,'package.json'))('wrangler');
  const open=()=>getPlatformProxy({configPath:join(root,'wrangler.toml'),persist:{path:join(root,'.wrangler/state/v3')},remoteBindings:false});
  // Platform's runner alone migrates a database it created; Wrangler would start a second ledger.
  const preflight=await open();
  const platform=await platformLedger(preflight.env.DB,root,split).catch(error=>{throw error instanceof PortabilityError?refused(error):error;}).finally(()=>preflight.dispose());
  if(!platform)await store.run('Applying Mango data migrations','pnpm',['exec','wrangler','d1','migrations','apply','mango-local','--local','--persist-to','.wrangler/state','--config','wrangler.toml'],{cwd:root,signal,env});
  // A format number or a mode is no secret, and hiding it would garble every date and path in the report.
  store.addSecrets(Object.values(settings.values).filter(value=>value.length>=8));
  const proxy=await open();
  try {
    await retireTransfers(proxy.env.DB,{ASSETS_BUCKET:proxy.env.ASSETS_BUCKET});
    const pending=await proxy.env.DB.prepare("SELECT 1 FROM audience_erasures WHERE state='pending' LIMIT 1").first();
    if(pending)throw new PortabilityError('contact_erasure_in_progress',409);
    const policy=portabilityPolicy({contactHashSalt:localContactHashSalt(vars),sessionSigningKey:vars.SESSION_SIGNING_KEY});
    const migrations=(admitted,runtime)=>restoreMigrations(proxy.env.DB,root,admitted,split,runtime);
    const manifest=direction==='import'?await archiveManifest(path):undefined;
    // The engine can match such a backup with the migrations. Mango still asks the owner to acknowledge it.
    if(manifest&&manifest.version===2&&manifest.schemaObjects===undefined&&acknowledgeUnverifiedSchemaObjects!==true)throw new PortabilityError('schema_mismatch:legacy_schema',409);
    const later=manifest&&journal?await laterDecisions(path,journal,policy):undefined;
    const admission=manifest?await admitFirstRunRows(proxy.env.DB,manifest,policy,migrations):{policy,migrations:()=>migrations(policy),settle:async()=>{}};
    let restored=false;
    try {
      const service=await createPortability({db:proxy.env.DB,buckets:{ASSETS_BUCKET:proxy.env.ASSETS_BUCKET},policy:admission.policy,migrations:admission.migrations});
      const result=await transferArchive(service,direction,path,signal,{acknowledgeUnverifiedSchemaObjects:acknowledgeUnverifiedSchemaObjects===true});
      restored=true;
      if(later) {
        await applyLaterDecisions(proxy.env.DB,proxy.env.ASSETS_BUCKET,localContactHashSalt(vars),later,text=>store.report(text));
        store.report(`Restored as of ${manifest.exportedAt}. Deleted again: ${later.deleted.length} people. Everyone who had unsubscribed or was blocked by ${later.manifest.exportedAt} is stopped here too.`);
      } else if(manifest)store.report(`Restored as of ${manifest.exportedAt}. Anyone deleted, unsubscribed or blocked after that moment is back as they were then. If a later backup exists, do not use this copy: restore into a new empty copy with --input and this file, and --journal and the later one.`);
      return result;
    } finally {await admission.settle(restored);}
  } catch(error) {
    if(error instanceof RerError)throw error;
    if(error instanceof PortabilityError)throw refused(error);
    if(error.code==='EEXIST')throw refuse('Export requires a new archive path.');
    throw new RerError('transfer_failed','Mango local transfer failed; preserve private settings and archive.',1);
  } finally {await proxy.dispose();}
}
export const portability={export:context=>run('export',context),import:context=>run('import',context)};
