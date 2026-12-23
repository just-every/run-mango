// @ts-nocheck -- Native Worker/D1 integration; only Shopify and mail network edges are doubled.
import {builtConnectionsSourceJourney} from '../go-live/built-source-journey';
import {exportedStoreRecords,assertSourceFacts} from '../store/source-export-proof';
import {expect,test} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createHash,createHmac} from 'node:crypto';
import {shopifyRuntime,secret} from './runtime.mjs';
import {portableHash} from '../../src/core/features/audience/portable-hashes';
import {createDatabase} from '../../src/core/platform/db/client';
import {createSyncRunRepository} from '../../src/core/features/store/sync-run-repository';
import {createCommerceEventLog} from '../../src/core/features/store/shopify/event-log';
import {seedShopify,page,order,customer,product,variant,inventory,id,at,line,bag} from './fixtures';

const digest=(raw:string)=>createHash('sha256').update(raw).digest('hex');
async function sync(f,session,type){
  const queued=await f.call('/api/store/sync',{method:'POST',cookie:session,body:{sourceType:type}});
  expect(queued.status,await queued.clone().text()).toBe(202);
  const outcomes=await (await f.call('/test/run-queue',{method:'POST'})).json();
  expect(outcomes).toEqual([expect.objectContaining({command:expect.objectContaining({kind:'source.sync',payload:expect.objectContaining({sourceType:type})}),attempts:1})]);
  return outcomes;
}
async function webhook(f,body,options={}){
  const raw=typeof body==='string'?body:JSON.stringify(body);
  return f.call('/webhooks/commerce/shopify',{method:'POST',raw,headers:{'X-Shopify-Hmac-Sha256':createHmac('sha256',secret).update(raw).digest('base64'),'X-Shopify-Shop-Domain':'mango-shop.myshopify.com','X-Shopify-Topic':'carts/update','X-Shopify-Webhook-Id':'delivery-1','X-Shopify-Event-Id':'event-1',...options}});
}
function observation(name='product_viewed',eventId=crypto.randomUUID()){
  return {version:1,channel:'test-channel',id:eventId,name,timestamp:new Date(Date.now()-1000).toISOString(),privacy:{analytics:true,marketing:true,saleOfData:true},lines:[{productId:id('Product',21),variantId:id('ProductVariant',31),quantity:1}]};
}
async function proxy(f,body,context={}){
  const raw=JSON.stringify(body),params=new URLSearchParams({shop:'mango-shop.myshopify.com',logged_in_customer_id:'11',path_prefix:'/apps/mango-signals',timestamp:String(Math.floor(Date.now()/1000)),body_digest:digest(raw),event_id:body.id,...context});
  const canonical=[...params.keys()].map(key=>`${key}=${params.getAll(key).join(',')}`).sort().join('');
  params.set('signature',createHmac('sha256',secret).update(canonical).digest('hex'));
  return f.call(`/webhooks/commerce/shopify/observations?${params}`,{method:'POST',raw});
}
const day=86_400_000;
/** Two shoppers browse, one withdraws: everyone else's audience stays current, and the log keeps 30 days. */
export const walk1 = async()=>{
  const f=await shopifyRuntime();
  try{
    await seedShopify(f.fixture);const session=await f.owner();
    for(const type of ['product','variant','order','refund'])expect(await sync(f,session,type)).toEqual([expect.objectContaining({ack:true})]);
    await orderFilingJourney(f,session);
    await observationLogJourney(f,session);
  }finally{await f.close();}
};
/** An order stands with the reader whose address it carries. A shared phone number decides only when it has none. */
async function orderFilingJourney(f,session){
  await sync(f,session,'customer');
  const orders=[[161,'partner@example.test'],[162,null]].map(([n,email])=>({...order,id:id('Order',n),refunds:[],returns:{nodes:[],pageInfo:{hasNextPage:false,endCursor:null}},
    customer:{...customer,id:id('Customer',n),email,firstName:'Robin',lastName:'Partner'}}));
  await f.fixture('orders:',{data:{orders:{nodes:orders,pageInfo:{hasNextPage:false,endCursor:null}}}});
  const filed=async()=>{expect(await sync(f,session,'order')).toEqual([expect.objectContaining({ack:true})]);
    return Object.fromEntries((await f.db.prepare("SELECT s.provider_source_id source,c.email FROM source_records s LEFT JOIN contacts c ON c.id=s.contact_id WHERE s.source_type='order'").all()).results.map(row=>[row.source.split('/').at(-1),row.email]));};
  expect(await filed()).toMatchObject({161:'partner@example.test',162:customer.email});
  expect((await f.db.prepare('SELECT c.email,c.display_name FROM contact_phones p JOIN contacts c ON c.id=p.contact_id WHERE p.phone_e164=?').bind(customer.phone).all()).results).toEqual([{email:customer.email,display_name:'Test Customer'}]);
  // An order an earlier version filed by its phone number is not moved by a sync. The owner can find it and release it.
  const holder=(await f.db.prepare('SELECT id FROM contacts WHERE email=?').bind(customer.email).first()).id;
  await f.db.prepare("UPDATE source_records SET contact_id=? WHERE provider_source_id=?").bind(holder,orders[0].id).run();
  expect(await filed()).toMatchObject({161:customer.email});
  const misfiled=await f.db.prepare(`SELECT s.id,s.provider_source_id source FROM source_records s WHERE s.source_type='order' AND s.contact_id IS NOT NULL AND json_extract(s.payload,'$.customer.email') IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM contact_email_addresses e WHERE e.contact_id=s.contact_id AND e.email=lower(trim(json_extract(s.payload,'$.customer.email'))))`).all();
  expect(misfiled.results).toEqual([{id:expect.any(String),source:orders[0].id}]);
  await f.db.prepare('UPDATE source_records SET contact_id=NULL WHERE id=?').bind(misfiled.results[0].id).run();
  expect(await filed()).toMatchObject({161:'partner@example.test',162:customer.email});
  await f.fixture('orders:',{data:{orders:{nodes:[order],pageInfo:{hasNextPage:false,endCursor:null}}}});
}
async function observationLogJourney(f,session){
  const audience=async(sourceType,lookbackDays)=>(await (await f.call('/api/campaign-authoring/audience',{method:'POST',cookie:session,body:{exclusionRulesJson:'[]',channels:['email'],
    inclusionRuleJson:JSON.stringify({version:1,operator:'all',predicates:[{sourceType,field:'productId',comparator:'eq',value:id('Product',21),lookbackDays}]})}})).json());
  const current=async(days=30)=>{for(const source of ['cart','browsing']){const found=await audience(source,days);expect(found.status,`${source} ${days}: ${JSON.stringify(found)}`).toBe('ok');}};
  const log=async()=>(await f.db.prepare('SELECT event_id FROM commerce_observations ORDER BY sequence').all()).results.map(row=>row.event_id);
  const page=async(cursor)=>f.call(`/api/store/observations?${new URLSearchParams({sourceType:'browsing-event',...(cursor?{cursor}:{})})}`,{cookie:session});
  // The Cron also queues its hourly syncs. They run before the next step.
  const cron=async()=>{const jobs=await (await f.call('/test/scheduled')).json();await f.call('/test/run-queue',{method:'POST'});return jobs;};
  await f.fixture('customers:',{data:{customers:{nodes:[customer,{...customer,id:id('Customer',12),email:'second@example.test',phone:'+61400000012'}],pageInfo:{hasNextPage:false,endCursor:null}}}});
  await sync(f,session,'customer');
  // This shop connected 60 days ago.
  await f.db.prepare('UPDATE commerce_channels SET coverage_start=coverage_start-?1,retention_start=retention_start-?1').bind(60*day).run();
  const staying=observation(),leaving=observation(),revoked={...observation('privacy_revoked'),lines:[]};
  for(const [body,shopper] of [[staying,'12'],[observation('product_added_to_cart'),'12'],[leaving,'11']])
    expect((await proxy(f,body,{logged_in_customer_id:shopper})).status).toBe(204);
  for(const source of ['cart','browsing-event'])expect(await sync(f,session,source)).toEqual([expect.objectContaining({ack:true})]);
  await current();
  const filler=(prefix,count,received)=>f.db.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<?1) INSERT INTO commerce_observations(channel,event_id,source_type,source_id,contact_id,occurred_at,provider_updated_at,received_at,payload,digest)
    SELECT 'test-channel',?2||i,'browsing-event',?2||i,NULL,?3,?3,?3,'{}','synthetic' FROM n`).bind(count,prefix,received).run();
  await filler('page-',120,Date.now());
  const opened=await (await page()).json();expect(opened.nextCursor).toBeTruthy();
  revoked.timestamp=new Date().toISOString();
  expect((await proxy(f,revoked,{logged_in_customer_id:'11'})).status).toBe(204);
  expect(await log()).toContain(staying.id);expect(await log()).not.toContain(leaving.id);
  // What the withdrawn shopper viewed is gone. Everyone else's stays current.
  await current();
  expect((await f.db.prepare("SELECT provider_source_id FROM source_records WHERE source_type='browsing-event' AND payload LIKE '%product_viewed%'").all()).results).toEqual([{provider_source_id:`shopify-observation:${staying.id}`}]);
  // A reader paging the log is still told to begin again after a withdrawal.
  const interrupted=await page(opened.nextCursor);expect(interrupted.status).toBe(409);expect((await interrupted.json()).detail).toContain('Restart the bounded range');
  // A sync that was reading at that moment goes on to the end of its range.
  const syncing=await createCommerceEventLog(createDatabase(f.db),'test-channel').read('browsing-event',opened.nextCursor,true);
  expect(syncing.coverage).toMatchObject({complete:true});expect(syncing.records.map(record=>record.sourceId)).toContain('page-120');
  // Rows Mango has already read are kept 30 days, then cleared by the Cron without a gap in any audience.
  await f.db.prepare("DELETE FROM commerce_observations WHERE event_id LIKE 'page-%'").run();
  await f.db.prepare('UPDATE commerce_observations SET received_at=received_at-?').bind(29*day).run();
  const recent=await log();
  expect((await cron()).filter(result=>result!=='fulfilled')).toEqual([]);
  expect(await log()).toEqual(recent);
  await f.db.prepare('UPDATE commerce_observations SET received_at=received_at-?').bind(2*day).run();
  const fresh=observation('product_viewed');expect((await proxy(f,fresh,{logged_in_customer_id:'12'})).status).toBe(204);
  await cron();
  expect(await log()).toEqual([fresh.id]);
  expect(await f.db.prepare('SELECT count(*) n FROM commerce_privacy_controls').first()).toEqual({n:1});
  await current();await current(45);
  const floor=(await f.db.prepare('SELECT retention_start FROM commerce_channels').first()).retention_start;
  expect(Math.abs(floor-(Date.now()-30*day))).toBeLessThan(120_000);
  expect((await (await page()).json()).coverage.from).toBe(floor);
  // Rows nobody read before their 30 days ended leave a gap, and an audience that needs them says so.
  await f.db.prepare('DELETE FROM commerce_source_coverage WHERE source_type=?').bind('browsing-event').run();
  await filler('unread-',1,Date.now()-31*day);await f.db.prepare("UPDATE commerce_observations SET sequence=(SELECT min(sequence)-1 FROM commerce_observations) WHERE event_id='unread-1'").run();
  await cron();expect(await log()).toEqual([fresh.id]);
  expect(await sync(f,session,'browsing-event')).toEqual([expect.objectContaining({ack:true})]);
  await current(29);expect(await audience('browsing',45)).toMatchObject({status:'stale'});
}

export const walk0 = async()=>{
  const f=await shopifyRuntime();
  try{
    await seedShopify(f.fixture);const session=await f.owner();
    await f.fixture('products:',{data:{products:page([product()],'products-next')}});
    await f.fixture('products:products-next',{data:{products:page([product(22)])}});
    await f.fixture('inventoryItems:',{data:{inventoryItems:page([{...inventory,inventoryLevels:page(inventory.inventoryLevels.nodes,'levels-next')}])}});
    await f.fixture(`${inventory.id}:levels-next`,{data:{node:{inventoryLevels:page([{...inventory.inventoryLevels.nodes[0],id:'gid://shopify/InventoryLevel/101?inventory_item_id=41',location:{id:id('Location',2),name:'Sydney',isActive:true}}])}}});
    expect((await f.call('/api/store/sync',{method:'POST',body:{sourceType:'customer'}})).status).toBe(401);
    for(const type of ['customer','product','variant','inventory','order','refund'])expect(await sync(f,session,type)).toEqual([expect.objectContaining({ack:true})]);
    const rows=(await f.db.prepare('SELECT source_type,payload,occurred_at,contact_id FROM source_records ORDER BY source_type').all()).results;
    const imported=type=>rows.find(row=>row.source_type===type);
    expect(JSON.parse(imported('inventory').payload).levels).toHaveLength(2);
    expect(JSON.parse(imported('inventory').payload).levels[0].quantities).toContainEqual({name:'available',quantity:7});
    expect(JSON.parse(imported('order').payload)).toMatchObject({lines:[{productId:id('Product',21)},{productId:id('Product',22)}],returns:[{lines:[{line:{productId:id('Product',21)}}]}],received:{shop:{amount:'48.00',currency:'AUD'}},refunds:[{financialState:'SUCCESS',transactions:[{status:'SUCCESS'}]}]});
    expect(imported('order').occurred_at).toBe(Date.parse(at));
    await f.fixture(`node:${order.id}`,{data:{node:order}});
    expect((await webhook(f,{id:51,admin_graphql_api_id:order.id},{'X-Shopify-Topic':'orders/updated','X-Shopify-Webhook-Id':'admin-order','X-Shopify-Event-Id':'admin-order'})).status).toBe(204);
    expect(await f.db.prepare("SELECT count(*) n FROM source_records WHERE source_type='order'").first()).toEqual({n:1});
    const status=await (await f.call('/api/store',{cookie:session})).json();
    expect(status.sourceSyncs.filter(row=>['customer','product','variant','inventory','order','refund'].includes(row.sourceType)).every(row=>row.lastSuccessfulAt&&!row.lastError)).toBe(true);
    expect((await f.db.prepare("SELECT email_status,sms_status FROM contacts WHERE id=?").bind(imported('customer').contact_id).first())).toMatchObject({email_status:'non-subscribed',sms_status:'non-subscribed'});
    expect((await f.db.prepare("SELECT product_id FROM source_activities WHERE kind='order' ORDER BY product_id").all()).results).toEqual([{product_id:id('Product',21)},{product_id:id('Product',22)}]);
    // A Worker whose clock trails D1 can still claim and checkpoint a fresh
    // run, and the next Worker cannot reclaim its live lease.
    const runs = createSyncRunRepository(createDatabase(f.db));
    const leaseMs = 120_000;
    const behind = new Date(Date.now() - 2 * leaseMs);
    const runId = crypto.randomUUID();
    await runs.ensure(runId, 'shopify', 'product', behind);
    const claimed = await runs.claim(runId, behind, leaseMs);
    expect(claimed?.leaseExpiresAt).toBeGreaterThan(Date.now());
    await runs.renew(runId, claimed.leaseToken, behind, leaseMs);
    const pageCheckpoint = await runs.checkpoint(claimed, claimed.leaseToken, 'next-page', 'next-page-digest', 0, behind, leaseMs);
    expect(pageCheckpoint.leaseExpiresAt).toBeGreaterThan(Date.now());
    expect(await runs.claim(runId, new Date(), leaseMs)).toBeNull();
    expect((await runs.checkpoint(pageCheckpoint, claimed.leaseToken, undefined, undefined, 0, behind, leaseMs)).state).toBe('completed');
    const updated={...order,updatedAt:'2026-10-02T10:00:00.000Z',lineItems:page([line()],'more')};
    await f.fixture('orders:',{data:{orders:page([updated])}});
    await f.fixture(`${order.id}:more`,{errors:[{message:'access denied'}],data:{node:{lineItems:page([])}}});
    const failedDelivery=await sync(f,session,'order');
    expect(failedDelivery).toEqual([expect.objectContaining({ack:false})]);
    const failed=await f.db.prepare("SELECT last_successful_at,last_error FROM source_syncs WHERE source_type='order'").first();
    expect(failed.last_successful_at).not.toBeNull();expect(failed.last_error).toContain('GraphQL');
    const failedStatus=await (await f.call('/api/store',{cookie:session})).json();
    expect(failedStatus.syncRuns.find(run=>run.sourceType==='order')).toMatchObject({state:'failed',lastError:expect.stringContaining('GraphQL')});
    await f.fixture(`${order.id}:more`,{data:{node:{lineItems:page([line(62,22,32)])}}});
    const retried=await (await f.call('/test/run-queue',{method:'POST'})).json();
    expect(retried).toEqual([expect.objectContaining({ack:true,id:failedDelivery[0].id,command:failedDelivery[0].command,attempts:failedDelivery[0].attempts+1})]);
    expect(await f.db.prepare("SELECT count(*) n,min(occurred_at) t FROM source_records WHERE source_type='order'").first()).toEqual({n:1,t:Date.parse(at)});
    expect(await f.db.prepare("SELECT exhaustive FROM commerce_source_coverage WHERE source_type='order'").first()).toEqual({exhaustive:1});
    // Ten individually bounded Shopify child requests span longer than the
    // original lease. Progress must renew the actual D1 owner, not restart pages.
    const longOrder={...updated,totalPriceSet:bag('264.00'),currentTotalPriceSet:bag('252.00'),totalReceivedSet:bag('264.00'),lineItems:page([line()],'long-0')};
    await f.fixture('orders:',{data:{orders:page([longOrder])}});
    for(let index=0;index<10;index++)await f.fixture(`${order.id}:long-${index}`,{data:{node:{lineItems:page([line(1000+index,22,32)],index===9?undefined:`long-${index+1}`)}}},13000);
    expect(await sync(f,session,'order')).toEqual([expect.objectContaining({ack:true})]);
    const timed=(await f.db.prepare("SELECT * FROM test_shopify_http WHERE request_key LIKE '%:long-%' ORDER BY rowid").all()).results;
    expect(timed).toHaveLength(10);
    expect(timed.every(call=>call.ended_at<call.lease_expires_at)).toBe(true);
    expect(timed.at(-1).ended_at).toBeGreaterThan(timed[0].lease_expires_at);
    const hydrated=JSON.parse((await f.db.prepare("SELECT payload FROM source_records WHERE source_type='order' AND provider_source_id=?").bind(order.id).first()).payload);
    expect(hydrated.lines).toHaveLength(11);
    await f.fixture('products:',{data:{products:{pageInfo:{hasNextPage:false,endCursor:null}}}});
    expect(await sync(f,session,'product')).toEqual([expect.objectContaining({ack:false})]);
    // A rejected financial fact or conflicting receipt cannot import even the
    // buyer's identity or claim an existing portable opt-out before rollback.
    const buyer={...customer,id:id('Customer',111),email:'new-buyer@example.test',phone:'+61400000111',firstName:'New',lastName:'Buyer'};
    const nextOrder={...order,id:id('Order',151),customer:buyer,refunds:[],returns:page([])};
    const body={id:151,admin_graphql_api_id:nextOrder.id};
    const delivery={'X-Shopify-Topic':'orders/create','X-Shopify-Webhook-Id':'atomic-order','X-Shopify-Event-Id':'atomic-order'};
    await f.db.prepare("INSERT INTO surviving_opt_outs(id,destination_hash,channel,reason,occurred_at,created_at,updated_at) VALUES(?,?,'email','imported-opt-out',?,?,?)").bind('portable-new-buyer',portableHash(buyer.email),Date.parse(at),Date.parse(at),Date.parse(at)).run();
    const identities=async()=>Promise.all(['contacts','contact_email_addresses','contact_phones','audience_portable_hashes','surviving_opt_outs'].map(async table=>(await f.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()).results));
    const pristine=await identities();
    await f.fixture(`node:${nextOrder.id}`,{data:{node:{...nextOrder,totalPriceSet:{shopMoney:{amount:'1.5',currencyCode:'JPY'},presentmentMoney:{amount:'1.5',currencyCode:'JPY'}}}}});
    expect((await webhook(f,body,delivery)).status).toBe(422);
    expect(await identities()).toEqual(pristine);
    await f.fixture(`node:${nextOrder.id}`,{data:{node:nextOrder}});
    await f.db.prepare("CREATE TRIGGER test_order_activity_failure BEFORE INSERT ON source_activities WHEN NEW.kind='order' BEGIN SELECT RAISE(ABORT,'injected source transaction failure'); END").run();
    expect((await webhook(f,body,delivery)).status).toBe(422);
    expect(await identities()).toEqual(pristine);
    expect(await f.db.prepare('SELECT count(*) n FROM source_records WHERE provider_source_id=?').bind(nextOrder.id).first()).toEqual({n:0});
    await f.db.prepare('DROP TRIGGER test_order_activity_failure').run();
    expect((await webhook(f,body,delivery)).status).toBe(204);
    expect((await webhook(f,body,delivery)).status).toBe(204);
    expect(await f.db.prepare('SELECT email_status,sms_status FROM contacts WHERE email=?').bind(buyer.email).first()).toEqual({email_status:'unsubscribed',sms_status:'non-subscribed'});
    const accepted=await identities();
    const collision={...nextOrder,id:id('Order',152),customer:{...buyer,id:id('Customer',112),email:'collision-buyer@example.test',phone:'+61400000112'}};
    await f.fixture(`node:${collision.id}`,{data:{node:collision}});
    expect((await webhook(f,{id:152,admin_graphql_api_id:collision.id},delivery)).status).toBe(422);
    expect(await identities()).toEqual(accepted);
    expect(await f.db.prepare('SELECT count(*) n FROM source_records WHERE provider_source_id=?').bind(collision.id).first()).toEqual({n:0});
    const access={shop:{myshopifyDomain:'mango-shop.myshopify.com',storefrontUrl:'https://store.example.test'},currentAppInstallation:{accessScopes:[{handle:'read_orders'}]}};
    await f.fixture('MangoAccess',{data:access});
    const denied=await f.call('/api/store/sync',{method:'POST',cookie:session,body:{sourceType:'order'}});expect(denied.status).toBe(409);
  }finally{await f.close();}
};
