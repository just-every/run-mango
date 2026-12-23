import {databaseNow,type CapacityLevels} from './signup-capacity';
import type {SignupRefusalReason} from './signup-refusals';

type Counter={key:string;seconds:number;limit:number;reason:SignupRefusalReason};
type Input={id:string;destinationHash:string;networkKey:string;kiosk:boolean;challenged:boolean;confirmation:boolean;networkBlockKey?:string;destinationCounterKey?:string;oncePerHour?:boolean;levels:CapacityLevels};

/** The unique request claim and all accepted counters are one D1 transaction.
 * Duplicate losers never reserve capacity; no provider work precedes this claim. */
function counterPlan(input:Input) {
  const {levels:l,networkKey:k}=input;
  const counters:Counter[]=input.kiosk?[
    {key:`signup-kiosk:${k}`,seconds:3600,limit:l.kioskNetwork,reason:'kiosk-allowance'},
    {key:'signup-kiosk-global',seconds:3600,limit:l.kioskGlobal,reason:'global-allowance'},
  ]:[
    {key:`signup:${k}`,seconds:3600,limit:input.challenged?l.networkChallenged:l.networkUnchallenged,reason:'network-rate-limit'},
    {key:input.challenged?'signup-challenged-global':'signup-global',seconds:3600,limit:input.challenged?l.globalHour:l.unchallengedHour,reason:'global-allowance'},
    {key:input.challenged?'signup-challenged-minute':'signup-global-minute',seconds:60,limit:input.challenged?l.globalMinute:l.unchallengedMinute,reason:'global-allowance'},
  ];
  // Without a challenge the /48 around an IPv6 network leaves two thirds of each shared pool to everyone else.
  if(!input.kiosk&&!input.challenged&&input.networkBlockKey){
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
  const available=counters.map(c=>`NOT EXISTS(SELECT 1 FROM oa_limits WHERE key=? AND (window>${window(c.seconds)} OR (window=${window(c.seconds)} AND count>=?)))`).join(' AND ');
  const values=counters.flatMap(c=>[c.key,c.limit]);
  // Checked inside the claim, so two requests at the same moment cannot both pass.
  const open=input.oncePerHour?openRequest:'0',openValues=input.oncePerHour?[input.destinationHash]:[];
  const results=await db.batch([
    // Capture the rejection observation before reservation changes the counts.
    db.prepare(`SELECT EXISTS(SELECT 1 FROM audience_signup_requests WHERE id=?) OR ${open} AS duplicate,${databaseNow} AS now,${counters.map((c,i)=>`EXISTS(SELECT 1 FROM oa_limits WHERE key=? AND (window>${window(c.seconds)} OR (window=${window(c.seconds)} AND count>=?))) AS blocked${i}`).join(',')}`).bind(input.id,...openValues,...values),
    db.prepare(`INSERT INTO audience_signup_requests(id,destination_hash,status,created_at)
      SELECT ?,?,'reserved',${databaseNow} WHERE NOT ${open} AND ${available} ON CONFLICT(id) DO NOTHING RETURNING created_at`)
      .bind(input.id,input.destinationHash,...openValues,...values),
    ...counters.map(c=>db.prepare(`INSERT INTO oa_limits(key,window,count)
      SELECT ?,CAST(created_at/${c.seconds*1000} AS INTEGER),1 FROM audience_signup_requests WHERE id=? AND status='reserved'
      ON CONFLICT(key) DO UPDATE SET window=excluded.window,count=CASE WHEN oa_limits.window=excluded.window THEN oa_limits.count+1 ELSE 1 END`)
      .bind(c.key,input.id)),
    db.prepare(markSeen(" FROM audience_signup_requests WHERE id=? AND status='reserved'")).bind(seenKey(input),input.id),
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

/** A request that is acknowledged but captures nothing still counts as one address asked for by this network, once an hour.
 * Otherwise what the network has left would tell a stranger whether Mango knows the address. The shared pools stay unspent. */
export async function countAcknowledged(db:D1Database,input:Omit<Input,'id'>) {
  const [network,...rest]=counterPlan({...input,id:''}),own=[network,...rest.filter(counter=>counter.reason==='network-rate-limit')];
  await db.batch([
    db.prepare(markSeen(' WHERE 1')).bind(seenKey(input)),
    // Each statement writes one row or none, so changes() carries the first answer down the list.
    ...own.map(counter=>db.prepare(`INSERT INTO oa_limits(key,window,count) SELECT ?,CAST((${databaseNow})/${counter.seconds*1000} AS INTEGER),1 WHERE changes()=1
      ON CONFLICT(key) DO UPDATE SET window=excluded.window,count=CASE WHEN oa_limits.window=excluded.window THEN oa_limits.count+1 ELSE 1 END`).bind(counter.key)),
  ]);
}

/** Only a pre-handoff capture loser is refundable, exactly once, in its own windows. */
export async function refundSignup(db:D1Database,id:string,now:number,counters:Counter[]) {
  await db.batch([
    ...counters.map(c=>db.prepare(`UPDATE oa_limits SET count=MAX(0,count-1) WHERE key=? AND window=?
      AND EXISTS(SELECT 1 FROM audience_signup_requests WHERE id=? AND status='sending')
      AND NOT EXISTS(SELECT 1 FROM consent_handoff_claims WHERE id=?)`)
      .bind(c.key,Math.floor(now/(c.seconds*1000)),id,`${id}_confirmation`)),
    db.prepare("UPDATE audience_signup_requests SET status='duplicate' WHERE id=? AND status='sending' AND NOT EXISTS(SELECT 1 FROM consent_handoff_claims WHERE id=?)").bind(id,`${id}_confirmation`),
  ]);
}
