import {restoreRetainedBackup} from './retained-backup-flow';
import {expect,test} from '@playwright/test';
import {readFile,writeFile,stat,access} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {authorityRuntime} from './authority-runtime.mjs';
import {nativeDatabase,seedAuthority} from './authority-data.mjs';
import {endsMore} from '../../scripts/installer/later-decisions.mjs';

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
        INSERT INTO surviving_opt_outs(id,destination_hash,channel,reason,occurred_at,created_at,updated_at)
          VALUES('again','again','email','operator-recorded-opt-out',1,1,1);
        INSERT INTO reader_stops(id,destination_hash,asked_at,recorded_at,asked_how,recorded_by) VALUES('again','again',1,1,'email','agent');
        INSERT INTO agent_door_agents(id,name,sponsor,sponsor_name) VALUES('own-agent','Writer','owner','Owner');
        INSERT INTO agent_door_installer_grants(id,token_hash,request_jti,kid,agent,agent_name,job,scopes,sponsor,issued_at,expires_at)
          VALUES('own-key','hash','jti','own','own-agent','Writer','work','[]','owner',1,9999999999);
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
    const reader='archive-retained-contact@example.test';
    // After that backup one reader is deleted, another unsubscribes, and a third, who had agreed again, stops once more.
    // Restoring it beside a later one keeps all three decisions, the last one with its later time.
    db=await nativeDatabase(runtime.checkout);
    try {
      db.exec(`DELETE FROM contacts WHERE id='left-contact';
        INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
          VALUES('left','left','contact','receipt','erased','system','receipt','{}',2,2);
        UPDATE contacts SET email_status='unsubscribed',email_status_at=3 WHERE id='command-contact';
        UPDATE surviving_opt_outs SET occurred_at=3,updated_at=3 WHERE id='again';
        UPDATE reader_stops SET asked_at=3,recorded_at=4,asked_how='phone' WHERE id='again';
        UPDATE agent_door_agents SET revoked=1 WHERE id='own-agent';
        INSERT INTO contacts(id,email,display_name,email_status,sms_status,email_status_at,created_at,updated_at)
          VALUES('told','told@example.test','told@example.test','unsubscribed','non-subscribed',3,4,4),
            ('relayed','relayed@example.test','relayed@example.test','unsubscribed','non-subscribed',3,4,4);
        UPDATE contacts SET email_status='unsubscribed',email_status_at=3 WHERE id='archive-retained-contact';
        UPDATE contact_email_addresses SET channel_status='unsubscribed',channel_status_at=3 WHERE contact_id='archive-retained-contact'`);
      // Two people told another tool to stop: a reader, who has a second address since, and somebody Mango never met.
      // A third joined after that backup and stopped at the company's mail relay.
      for(const [contact,email,reason='company-stop'] of [['told','told@example.test'],['archive-retained-contact',reader],['archive-retained-contact','second@example.test'],
        ['relayed','relayed@example.test','provider-unsubscribe']]) {
        const hash=createHash('sha256').update(`${variables.CONTACT_HASH_SALT}:${email}`).digest('hex');
        db.prepare("INSERT OR IGNORE INTO contact_email_addresses(id,contact_id,email,channel_status,channel_status_at,created_at,updated_at) VALUES(?,?,?,'unsubscribed',3,4,4)").run(email,contact,email);
        db.prepare("INSERT INTO surviving_opt_outs(id,destination_hash,channel,reason,occurred_at,created_at,updated_at) VALUES(?,?,'email',?,3,4,4)").run('stop-'+email,hash,reason);
        db.prepare("INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at) VALUES(?,?,'opt-out','The door plate',3,4,4)").run(`said-elsewhere:${hash}:3`,contact);
      }
    } finally {db.close();}
    await runtime.command(['export','--output','exports/later.jsonl']);
    // A permission taken back as well is more than the older backup can carry. That restore stops before it writes.
    db=await nativeDatabase(runtime.checkout);
    try {db.prepare("INSERT INTO commerce_privacy_controls(contact_id,revoked_at) VALUES('command-contact',4)").run();}finally{db.close();}
    await runtime.command(['export','--output','exports/withdrawn.jsonl']);
    await runtime.command(['reset','--yes']);
    await writeFile(join(runtime.checkout,'.dev.vars'),settings,{mode:0o600});
    await expect(runtime.command(['import','--input','exports/restored.jsonl','--journal','exports/withdrawn.jsonl','--yes'])).rejects.toThrow();
    db=await nativeDatabase(runtime.checkout);
    try {expect(db.prepare('SELECT count(*) n FROM contacts').get()).toEqual({n:0});}finally{db.close();}
    decisionsThatNeedTheLaterBackup();
    await runtime.command(['import','--input','exports/restored.jsonl','--journal','exports/later.jsonl','--yes']);
    db=await nativeDatabase(runtime.checkout);
    try {
      expect(db.prepare("SELECT id,email_status FROM contacts WHERE id IN ('left-contact','command-contact')").all()).toEqual([{id:'command-contact',email_status:'unsubscribed'}]);
      expect(db.prepare("SELECT occurred_at,updated_at FROM surviving_opt_outs WHERE id='again'").all()).toEqual([{occurred_at:3,updated_at:3}]);
      expect(db.prepare("SELECT asked_at,recorded_at,asked_how FROM reader_stops WHERE id='again'").all()).toEqual([{asked_at:3,recorded_at:4,asked_how:'phone'}]);
      // Said to another tool: the stop, the address and the words are all here, so every tool can still be told.
      expect(db.prepare(`SELECT a.contact_id,a.email,a.channel_status,c.email_status,h.detail FROM contact_email_addresses a JOIN contacts c ON c.id=a.contact_id
        JOIN contact_history h ON h.contact_id=c.id JOIN surviving_opt_outs o ON h.id='said-elsewhere:'||o.destination_hash||':'||o.occurred_at AND o.id='stop-'||a.email ORDER BY a.email`).all())
        .toEqual([['archive-retained-contact',reader],['relayed','relayed@example.test'],['archive-retained-contact','second@example.test'],['told','told@example.test']]
          .map(([contact_id,email])=>({contact_id,email,channel_status:'unsubscribed',email_status:'unsubscribed',detail:'The door plate'})));
      // An agent the owner stopped since stays stopped. No backup holds a key.
      expect(db.prepare("SELECT revoked FROM agent_door_agents WHERE id='own-agent'").all()).toEqual([{revoked:1}]);
      expect(db.prepare('SELECT count(*) n FROM agent_door_installer_grants').get()).toEqual({n:0});
    } finally {db.close();}
  } finally {await runtime.close();}
});

/** Which later decisions a restore of an older backup repeats, and for which it asks for the later backup alone. */
function decisionsThatNeedTheLaterBackup() {
  type Rows=Record<string,Record<string,unknown>[]>;
  const none=Object.fromEntries(['contacts','contact_email_addresses','contact_phones','contact_merges','subscriber_topic_opt_outs','subscriber_preferences',
    'consent_attestations','commerce_privacy_controls','customer_reasons'].map(name=>[name,[]])) as Rows;
  const person=(id:string,status='subscribed',extra={})=>({id,email:id+'@example.test',email_status:status,sms_status:'non-subscribed',...extra});
  const at=(contact_id:string,status='subscribed',email=contact_id+'@example.test')=>({contact_id,email,channel_status:status});
  const two:Rows={...none,contacts:[person('a'),person('b')],contact_email_addresses:[at('a'),at('b')],
    consent_attestations:[{id:'yes',revoked_at:null}],customer_reasons:[{id:'why',withdrawn_at:null}]};
  const merged:Rows={...two,contacts:[person('b')],contact_email_addresses:[at('b','subscribed','a@example.test'),at('b')],contact_merges:[{merged_contact_id:'a',survivor_contact_id:'b'}]};
  const later:[string,boolean,Rows][]=[
    ['nothing new',false,two],
    ['a stop',false,{...two,contacts:[person('a','unsubscribed'),person('b')],contact_email_addresses:[at('a','unsubscribed'),at('b')]}],
    ['a deletion',false,{...two,contacts:[person('b')],contact_email_addresses:[at('b')]}],
    ['a pause',false,{...two,subscriber_preferences:[{contact_id:'a',updated_at:2}]}],
    ['a merge',false,merged],
    ['a merge and a stop at every address',false,{...merged,contacts:[person('b','unsubscribed')],contact_email_addresses:[at('b','unsubscribed','a@example.test'),at('b','unsubscribed')]}],
    ['a merge and a stop at one address',true,{...merged,contacts:[person('b','unsubscribed')],contact_email_addresses:[at('b','subscribed','a@example.test'),at('b','unsubscribed')]}],
    ['a merge and a topic left',true,{...merged,subscriber_topic_opt_outs:[{contact_id:'b',sender:'Mango',topic:'news'}]}],
    ['a merge and a pause',true,{...merged,subscriber_preferences:[{contact_id:'b',updated_at:2}]}],
    ['a new address',true,{...two,contacts:[person('a','subscribed',{email:'new@example.test'}),person('b')],contact_email_addresses:[at('a','non-subscribed'),at('a','subscribed','new@example.test'),at('b')]}],
    ['a yes no longer there',true,{...two,contacts:[person('a','non-subscribed'),person('b')],contact_email_addresses:[at('a','non-subscribed'),at('b')]}],
    ['a list permission taken back',true,{...two,consent_attestations:[{id:'yes',revoked_at:2}]}],
    ['a customer reason withdrawn',true,{...two,customer_reasons:[{id:'why',withdrawn_at:2}]}],
    ['a shop permission taken back',true,{...two,commerce_privacy_controls:[{contact_id:'a',revoked_at:2}]}],
  ];
  for(const [name,refused,after] of later)expect(endsMore(two,after),name).toBe(refused);
}

// Use the real 0127 trigger. A restored, unresolved handoff still owns its slot.
type Database = Awaited<ReturnType<typeof nativeDatabase>>;
function claim(db:Database,id:string) {
  return db.prepare(`UPDATE recipient_steps SET transport_disposition='handoff-unknown',attempt_count=attempt_count+1
    WHERE id=? AND transport_disposition='queued'`).run(id).changes;
}
function attempts(db:Database) {
  return db.prepare('SELECT sum(attempts) AS total FROM welcome_usage').get()?.total;
}
