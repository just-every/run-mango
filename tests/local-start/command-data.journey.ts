import {restoreRetainedBackup} from './retained-backup-flow';
import {expect,test} from '@playwright/test';
import {readFile,writeFile,stat,access} from 'node:fs/promises';
import {join} from 'node:path';
import {createRequire} from 'node:module';
import {authorityRuntime} from './authority-runtime.mjs';
import {nativeDatabase,seedAuthority} from './authority-data.mjs';

test('[DATA-001] rer upgrades a retained backup, exports private local records and assets, refuses overwrite, restores into an empty installation and retains the backup after reset',async()=>{
  test.setTimeout(900000);
  const runtime=await authorityRuntime();
  try {
    await restoreRetainedBackup(runtime);
    await runtime.setup(false);
    const variables=await runtime.variables();
    const settings=await readFile(join(runtime.checkout,'.dev.vars'),'utf8');
    let db=await nativeDatabase(runtime.checkout);
    try {
      db.prepare("INSERT INTO contacts(id,email,display_name,email_status,sms_status,created_at,updated_at) VALUES('command-contact','contact@example.test','Retained contact','subscribed','non-subscribed',1,1),('left-contact','left@example.test','Reader who leaves','subscribed','non-subscribed',1,1)").run();
      seedAuthority(db,variables.CONTACT_HASH_SALT,'archive');
      // What the first start of a copy set up with company answers leaves behind: no migration creates it.
      db.exec(`CREATE TABLE IF NOT EXISTS rer_first_run_rows (
 run TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE, fingerprints TEXT NOT NULL, PRIMARY KEY(run, name));
        INSERT INTO rer_first_run_rows VALUES('company','newsletter_first_content','[]');
`);
      db.exec(`
        INSERT INTO consent_evidence(id,contact_id,channel,destination,brand_or_legal_sender,message_category,
          frequency_disclosure,destination_jurisdiction,capture_method,capture_source,consent_text,consent_version,
          occurred_at,confirmation_required,confirmed_at,created_at,updated_at)
          VALUES('proof','command-contact','email','contact@example.test','Mango','newsletter','Weekly','AU',
            'hosted-signup-form','Hosted signup','Weekly news','v1',1,1,2,1,2);
        INSERT INTO welcome_nodes(revision_id,flow_id,position,delay_hours,reconciliation_ms)
          VALUES('welcome-one','welcome',1,0,60000),('welcome-two','welcome',2,24,60000);
        INSERT INTO recipient_steps(id,campaign_id,revision_id,step_id,contact_id,contact_identity_key,channel,
          destination,idempotency_key,transport_disposition,send_by_at,created_at,updated_at)
          VALUES('claim','newsletter','welcome-one','first','command-contact','command-contact','email',
            'contact@example.test','first-contact','queued',100,1,1),
            ('pending','followup','welcome-two','second','command-contact','command-contact','email',
            'contact@example.test','second-contact','queued',100,1,1);
      `);
      expect(claim(db,'claim')).toBe(1);
      expect(attempts(db)).toBe(1);
    } finally {db.close();}
    const {getPlatformProxy}=createRequire(join(runtime.checkout,'package.json'))('wrangler');
    const proxy=()=>getPlatformProxy({configPath:join(runtime.checkout,'wrangler.toml'),persist:{path:join(runtime.checkout,'.wrangler/state/v3')},remoteBindings:false});
    let store=await proxy();
    try {await store.env.ASSETS_BUCKET.put('command-original',new Uint8Array([0,1,7,128,255]),{httpMetadata:{contentType:'application/octet-stream'},customMetadata:{purpose:'roundtrip'}});}finally{await store.dispose();}
    await runtime.command(['export','--output','exports/source.jsonl']);
    await expect(runtime.command(['export','--output','exports/source.jsonl'])).rejects.toThrow();
    await expect(runtime.command(['import','--input','exports/source.jsonl','--yes'])).rejects.toThrow();
    await runtime.command(['reset','--yes']);
    await expect(access(join(runtime.checkout,'.dev.vars'))).rejects.toThrow();
    await access(join(runtime.checkout,'exports/source.jsonl'));
    await writeFile(join(runtime.checkout,'.dev.vars'),settings,{mode:0o600});
    await runtime.command(['import','--input','exports/source.jsonl','--yes']);
    await runtime.command(['export','--output','exports/restored.jsonl']);
    const closing=async(name:string)=>JSON.parse((await readFile(join(runtime.checkout,'exports',name),'utf8')).trim().split('\n').at(-1)!);
    expect((await closing('restored.jsonl')).contentHash).toBe((await closing('source.jsonl')).contentHash);
    expect((await stat(join(runtime.checkout,'exports/source.jsonl'))).mode&0o777).toBe(0o600);
    db=await nativeDatabase(runtime.checkout);
    try {
      expect(db.prepare("SELECT confirmed_at FROM consent_evidence WHERE id='proof'").get()).toEqual({confirmed_at:2});
      expect(db.prepare("SELECT count(*) n FROM contact_suppressions WHERE id LIKE 'archive-%'").get()).toEqual({n:5});
      expect(db.prepare("SELECT reason FROM surviving_opt_outs WHERE id='archive-opt-out'").get()).toEqual({reason:'prior opt-out'});
      expect(db.prepare("SELECT transport_disposition,attempt_count FROM recipient_steps WHERE id='claim'").get())
        .toEqual({transport_disposition:'handoff-unknown',attempt_count:1});
      expect(claim(db,'claim')).toBe(0);
      expect(attempts(db)).toBe(1);
      // The restored trigger still counts a fresh transition exactly once.
      expect(claim(db,'pending')).toBe(1);
      expect(claim(db,'pending')).toBe(0);
      expect(attempts(db)).toBe(2);
      expect(db.prepare("SELECT email,display_name FROM contacts WHERE id='command-contact'").get()).toMatchObject({email:'contact@example.test',display_name:'Retained contact'});
    } finally {db.close();}
    store=await proxy();
    try {const object=await store.env.ASSETS_BUCKET.get('command-original');expect(Array.from(new Uint8Array(await object.arrayBuffer()))).toEqual([0,1,7,128,255]);expect(object.customMetadata.purpose).toBe('roundtrip');}finally{await store.dispose();}
    // After that backup one reader is deleted and another unsubscribes. Restoring it beside a later one keeps both decisions.
    db=await nativeDatabase(runtime.checkout);
    try {
      db.exec(`DELETE FROM contacts WHERE id='left-contact';
        INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
          VALUES('left','left','contact','receipt','erased','system','receipt','{}',2,2);
        UPDATE contacts SET email_status='unsubscribed',email_status_at=3 WHERE id='command-contact'`);
    } finally {db.close();}
    await runtime.command(['export','--output','exports/later.jsonl']);
    await runtime.command(['reset','--yes']);
    await writeFile(join(runtime.checkout,'.dev.vars'),settings,{mode:0o600});
    await runtime.command(['import','--input','exports/restored.jsonl','--journal','exports/later.jsonl','--yes']);
    db=await nativeDatabase(runtime.checkout);
    try {
      expect(db.prepare("SELECT id,email_status FROM contacts WHERE id IN ('left-contact','command-contact')").all()).toEqual([{id:'command-contact',email_status:'unsubscribed'}]);
    } finally {db.close();}
  } finally {await runtime.close();}
});

// Use the real 0127 trigger. A restored, unresolved handoff still owns its slot.
type Database = Awaited<ReturnType<typeof nativeDatabase>>;
function claim(db:Database,id:string) {
  return db.prepare(`UPDATE recipient_steps SET transport_disposition='handoff-unknown',attempt_count=attempt_count+1
    WHERE id=? AND transport_disposition='queued'`).run(id).changes;
}
function attempts(db:Database) {
  return db.prepare('SELECT sum(attempts) AS total FROM welcome_usage').get()?.total;
}
