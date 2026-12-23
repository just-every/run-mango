import type {Context} from 'hono';
import {ulid} from '@/core/shared/ids';
import {databaseNow,type CapacityLevels} from './signup-capacity';
import type {SignupRefusalReason} from './signup-refusals';

/** `at` is the time a counter was spent, when that differs from the time of the claim. */
type Counter={key:string;seconds:number;limit:number;reason:SignupRefusalReason;at?:number};
/** With `reserved` the request already spent its network and installation counters (reserveSignup). */
type Input={id:string;destinationHash:string;networkKey:string;kiosk:boolean;challenged:boolean;confirmation:boolean;networkBlockKey?:string;destinationCounterKey?:string;oncePerHour?:boolean;levels:CapacityLevels;reserved?:SignupReservation};
export type SignupReservation={marker:string;now:number;pools:Counter[]};

/** The unique request claim and all accepted counters are one D1 transaction.
 * Duplicate losers never reserve capacity; no provider work precedes this claim. */
function counterPlan(input:Input) {
  const {levels:l,networkKey:k}=input;
  const counters:Counter[]=input.reserved?[]:input.kiosk?[
    {key:`signup-kiosk:${k}`,seconds:3600,limit:l.kioskNetwork,reason:'kiosk-allowance'},
    {key:'signup-kiosk-global',seconds:3600,limit:l.kioskGlobal,reason:'global-allowance'},
  ]:[
    {key:`signup:${k}`,seconds:3600,limit:input.challenged?l.networkChallenged:l.networkUnchallenged,reason:'network-rate-limit'},
    {key:input.challenged?'signup-challenged-global':'signup-global',seconds:3600,limit:input.challenged?l.globalHour:l.unchallengedHour,reason:'global-allowance'},
    {key:input.challenged?'signup-challenged-minute':'signup-global-minute',seconds:60,limit:input.challenged?l.globalMinute:l.unchallengedMinute,reason:'global-allowance'},
  ];
  // Without a challenge the /48 around an IPv6 network leaves two thirds of each shared pool to everyone else.
  if(!input.reserved&&!input.kiosk&&!input.challenged&&input.networkBlockKey){
    const share=(pool:number)=>Math.max(l.networkUnchallenged,Math.floor(pool/3));
    counters.push({key:`signup-block:${input.networkBlockKey}`,seconds:3600,limit:share(l.unchallengedHour),reason:'network-rate-limit'},
      {key:`signup-block-minute:${input.networkBlockKey}`,seconds:60,limit:share(l.unchallengedMinute),reason:'network-rate-limit'});
  }
  if(input.confirmation)counters.push({key:input.destinationCounterKey??`signup-email:${input.destinationHash}`,seconds:86400,limit:3,reason:'daily-allowance'});
  return counters;
}

export async function signupCapacityRefusal(db:D1Database,input:Input){
  const counters=counterPlan(input).filter(c=>c.reason!=='daily-allowance');
  const now=(await db.prepare(`SELECT ${databaseNow} AS now`).first<{now:number}>())!.now;
  for(const counter of counters){
    const row=await db.prepare('SELECT window,count FROM oa_limits WHERE key=?').bind(counter.key).first<{window:number;count:number}>();
    const window=Math.floor(now/(counter.seconds*1000));
    if(row&&(row.window>window||row.window===window&&row.count>=counter.limit))return {reason:counter.reason,retryAfter:counter.seconds-Math.floor(now/1000)%counter.seconds};
  }
}

/** An address's request of the last hour whose confirmation went out, may have gone out or is about to. Binds the
 * destination hash. A request that certainly sent nothing, was confirmed or lost its link to a later opt-out is over. */
const openRequest=`EXISTS(SELECT 1 FROM audience_signup_requests r LEFT JOIN consent_confirmations c ON c.consent_evidence_id=r.id
  WHERE r.destination_hash=? AND r.created_at>${databaseNow}-3600000 AND r.status NOT IN ('unsent','returned','duplicate')
    AND (r.status NOT IN ('failed','deferred') OR EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=r.id||'_confirmation'))
    AND (c.id IS NULL OR (c.confirmed_at IS NULL AND c.expires_at>${databaseNow}))
    AND NOT EXISTS(SELECT 1 FROM consent_evidence e JOIN contact_email_addresses a ON a.email=e.destination
      WHERE e.id=r.id AND a.channel_status='unsubscribed' AND a.channel_status_at>=e.occurred_at))`;

export async function admitSignup(db:D1Database,input:Input) {
  const counters=counterPlan(input);
  const window=(seconds:number)=>`CAST((${databaseNow})/${seconds*1000} AS INTEGER)`;
  const available=counters.map(c=>`NOT EXISTS(SELECT 1 FROM oa_limits WHERE key=? AND (window>${window(c.seconds)} OR (window=${window(c.seconds)} AND count>=?)))`).join(' AND ')||'1';
  const values=counters.flatMap(c=>[c.key,c.limit]);
  // Checked inside the claim, so two requests at the same moment cannot both pass.
  const open=input.oncePerHour?openRequest:'0',openValues=input.oncePerHour?[input.destinationHash]:[];
  const results=await db.batch([
    // Capture the rejection observation before reservation changes the counts.
    db.prepare(`SELECT EXISTS(SELECT 1 FROM audience_signup_requests WHERE id=?) OR ${open} AS duplicate,${databaseNow} AS now${counters.map((c,i)=>`,EXISTS(SELECT 1 FROM oa_limits WHERE key=? AND (window>${window(c.seconds)} OR (window=${window(c.seconds)} AND count>=?))) AS blocked${i}`).join('')}`).bind(input.id,...openValues,...values),
    db.prepare(`INSERT INTO audience_signup_requests(id,destination_hash,status,created_at)
      SELECT ?,?,'reserved',${databaseNow} WHERE NOT ${open} AND ${available} ON CONFLICT(id) DO NOTHING RETURNING created_at`)
      .bind(input.id,input.destinationHash,...openValues,...values),
    ...counters.map(c=>db.prepare(`INSERT INTO oa_limits(key,window,count)
      SELECT ?,CAST(created_at/${c.seconds*1000} AS INTEGER),1 FROM audience_signup_requests WHERE id=? AND status='reserved'
      ON CONFLICT(key) DO UPDATE SET window=excluded.window,count=CASE WHEN oa_limits.window=excluded.window THEN oa_limits.count+1 ELSE 1 END`)
      .bind(c.key,input.id)),
    db.prepare(markSeen(" FROM audience_signup_requests WHERE id=? AND status='reserved'")).bind(seenKey(input),input.id),
    // From here the request's own row says what became of it.
    ...(input.reserved?[db.prepare("DELETE FROM oa_limits WHERE key=? AND EXISTS(SELECT 1 FROM audience_signup_requests WHERE id=? AND status='reserved')").bind(input.reserved.marker,input.id)]:[]),
    db.prepare("UPDATE audience_signup_requests SET status='sending' WHERE id=? AND status='reserved'").bind(input.id),
  ]);
  if(results[1].results.length)return {kind:'accepted' as const,now:Number((results[1].results[0] as {created_at:number}).created_at),counters};
  const observation=results[0].results[0] as Record<string,number>;
  if(observation.duplicate)return {kind:'duplicate' as const};
  const blocked=counters.find((_,i)=>observation[`blocked${i}`]);
  if(!blocked)throw new Error('Signup admission changed without a duplicate or capacity refusal.');
  return {kind:'refused' as const,reason:blocked.reason,retryAfter:blocked.seconds-Math.floor(observation.now/1000)%blocked.seconds};
}

const seenKey=(input:Pick<Input,'destinationHash'|'networkKey'>)=>`signup-seen:${input.destinationHash}:${input.networkKey}`;
const markSeen=(source:string)=>`INSERT INTO oa_limits(key,window,count) SELECT ?,CAST((${databaseNow})/3600000 AS INTEGER),1${source}
  ON CONFLICT(key) DO UPDATE SET window=excluded.window WHERE oa_limits.window<excluded.window`;

const answeredPrefix='signup-answered:';
// An answered request that settled nothing by now lost its Worker (confirmation-resume.ts uses the same time).
const unfinishedSeconds=120;

/** Every limit of Mango's own, taken in one transaction BEFORE Mango looks at its list, so a refusal is the same for every
 * address. The network and the /48 around it spend one address an hour, the shared pools one request. The marker stands for a visitor who has
 * the answer and whose request is not settled yet: closeSignup, releaseSignup or the claim in admitSignup ends it. */
export async function reserveSignup(db:D1Database,input:Omit<Input,'id'|'confirmation'|'oncePerHour'|'reserved'>) {
  const counters=counterPlan({...input,id:'',confirmation:false}),marker=`${answeredPrefix}${input.kiosk?'kiosk':'hosted'}:${ulid()}`;
  const window=(seconds:number)=>`CAST((${databaseNow})/${seconds*1000} AS INTEGER)`;
  const full=(c:Counter)=>`EXISTS(SELECT 1 FROM oa_limits WHERE key=? AND (window>${window(c.seconds)} OR (window=${window(c.seconds)} AND count>=?)))`;
  const values=counters.flatMap(c=>[c.key,c.limit]),shared=(c:Counter)=>c.reason==='global-allowance';
  const results=await db.batch([
    db.prepare(`SELECT ${databaseNow} AS now,${counters.map((c,i)=>`${full(c)} AS blocked${i}`).join(',')}`).bind(...values),
    db.prepare(`INSERT INTO oa_limits(key,window,count) SELECT ?,CAST(strftime('%s','now') AS INTEGER),1
      WHERE ${counters.map(c=>`NOT ${full(c)}`).join(' AND ')} RETURNING window`).bind(marker,...values),
    ...counters.map(c=>db.prepare(`INSERT INTO oa_limits(key,window,count)
      SELECT ?,CAST(m.window/${c.seconds} AS INTEGER),1 FROM oa_limits m WHERE m.key=?
        ${shared(c)?'':'AND NOT EXISTS(SELECT 1 FROM oa_limits s WHERE s.key=? AND s.window>=CAST(m.window/3600 AS INTEGER))'}
      ON CONFLICT(key) DO UPDATE SET window=excluded.window,count=CASE WHEN oa_limits.window=excluded.window THEN oa_limits.count+1 ELSE 1 END`)
      .bind(c.key,marker,...(shared(c)?[]:[seenKey(input)]))),
    db.prepare(markSeen(' FROM oa_limits WHERE key=?')).bind(seenKey(input),marker),
  ]);
  const taken=results[1].results[0] as {window:number}|undefined;
  if(taken) {
    const now=taken.window*1000;
    return {kind:'reserved' as const,marker,now,pools:counters.filter(shared).map(c=>({...c,at:now}))};
  }
  const observation=results[0].results[0] as Record<string,number>,blocked=counters.find((_,i)=>observation[`blocked${i}`]);
  if(!blocked)throw new Error('Signup reservation changed without a capacity refusal.');
  return {kind:'refused' as const,reason:blocked.reason,retryAfter:blocked.seconds-Math.floor(observation.now/1000)%blocked.seconds};
}

/** The request is settled and keeps what it spent. */
export async function closeSignup(db:D1Database,reservation:SignupReservation) {
  await db.prepare('DELETE FROM oa_limits WHERE key=?').bind(reservation.marker).run();
}

/** The request is settled without a capture: the shared pools get theirs back once, in the windows it came from. */
export async function releaseSignup(db:D1Database,reservation:SignupReservation) {
  await db.batch([
    ...reservation.pools.map(c=>db.prepare('UPDATE oa_limits SET count=MAX(0,count-1) WHERE key=? AND window=? AND EXISTS(SELECT 1 FROM oa_limits WHERE key=?)')
      .bind(c.key,Math.floor(reservation.now/(c.seconds*1000)),reservation.marker)),
    db.prepare('DELETE FROM oa_limits WHERE key=?').bind(reservation.marker),
  ]);
}

/** Runs what depends on the list once the visitor has the answer, so neither the answer nor its time does. A failure keeps
 * its durable trace (the marker above or the request's own row) and one log line, never an address or a relay pass. */
export async function afterAnswer(context:Context,work:()=>Promise<unknown>) {
  const run=work().catch(error=>{console.error(JSON.stringify({event:'mango.signup_unfinished',cause:error instanceof Error?error.name:typeof error}));});
  let worker:Context['executionCtx']|undefined;
  try {worker=context.executionCtx;} catch { /* Outside a Worker nothing would keep the work alive, so it is awaited. */ }
  if(worker)worker.waitUntil(run); else await run;
}

const unfinished=async(db:D1Database,now:number,rows:number)=>(await db.prepare('SELECT key FROM oa_limits WHERE key GLOB ? AND window<? LIMIT ?')
  .bind(`${answeredPrefix}*`,Math.floor(now/1000)-unfinishedSeconds,rows).all<{key:string}>()).results;
export const unfinishedSignups=async(db:D1Database,now:number)=>(await unfinished(db,now,1)).length>0;

/** Counts each visitor who was answered while Mango never got as far as recording an outcome. No mail is claimed. */
export async function countUnfinishedSignups(db:D1Database,now:number) {
  // Counting and clearing are one transaction, so two ticks at the same moment count a visitor once.
  for(const {key} of await unfinished(db,now,20))await db.batch([
    db.prepare(`INSERT INTO signup_refusal_hours(hour,form,reason,refusals) SELECT ?,?,?,1 WHERE EXISTS(SELECT 1 FROM oa_limits WHERE key=?)
      ON CONFLICT(hour,form,reason) DO UPDATE SET refusals=refusals+1`)
      .bind(Math.floor(now/3_600_000),key.startsWith(`${answeredPrefix}kiosk:`)?'kiosk':'hosted','delivery-failed' satisfies SignupRefusalReason,key),
    db.prepare('DELETE FROM oa_limits WHERE key=?').bind(key),
  ]);
}

// A claimed request whose Worker stopped before the sign-up was recorded. Nothing was sent, and nothing else would end it.
const uncaptured=`status='sending' AND created_at BETWEEN ?-86400000 AND ? AND NOT EXISTS(SELECT 1 FROM consent_evidence e WHERE e.id=audience_signup_requests.id)
  AND NOT EXISTS(SELECT 1 FROM consent_handoff_claims h WHERE h.id=audience_signup_requests.id||'_confirmation')`;
const uncapturedSignups=async(db:D1Database,now:number,rows:number)=>(await db.prepare(`SELECT id FROM audience_signup_requests WHERE ${uncaptured} LIMIT ?`)
  .bind(now,now-unfinishedSeconds*1000,rows).all<{id:string}>()).results;
export const hasUncapturedSignups=async(db:D1Database,now:number)=>(await uncapturedSignups(db,now,1)).length>0;

/** Counts those requests once and ends them, so the reader can ask again. The form is not on record: it counts as the hosted one. */
export async function endUncapturedSignups(db:D1Database,now:number) {
  for(const {id} of await uncapturedSignups(db,now,20))await db.batch([
    db.prepare(`INSERT INTO signup_refusal_hours(hour,form,reason,refusals) SELECT ?,'hosted',?,1 WHERE EXISTS(SELECT 1 FROM audience_signup_requests WHERE id=? AND status='sending')
      ON CONFLICT(hour,form,reason) DO UPDATE SET refusals=refusals+1`).bind(Math.floor(now/3_600_000),'delivery-failed' satisfies SignupRefusalReason,id),
    db.prepare("UPDATE audience_signup_requests SET status='unsent' WHERE id=? AND status='sending'").bind(id),
  ]);
}

/** Only a pre-handoff capture loser is refundable, exactly once, in its own windows. */
export async function refundSignup(db:D1Database,id:string,now:number,counters:Counter[]) {
  await db.batch([
    ...counters.map(c=>db.prepare(`UPDATE oa_limits SET count=MAX(0,count-1) WHERE key=? AND window=?
      AND EXISTS(SELECT 1 FROM audience_signup_requests WHERE id=? AND status='sending')
      AND NOT EXISTS(SELECT 1 FROM consent_handoff_claims WHERE id=?)`)
      .bind(c.key,Math.floor((c.at??now)/(c.seconds*1000)),id,`${id}_confirmation`)),
    db.prepare("UPDATE audience_signup_requests SET status='duplicate' WHERE id=? AND status='sending' AND NOT EXISTS(SELECT 1 FROM consent_handoff_claims WHERE id=?)").bind(id,`${id}_confirmation`),
  ]);
}
