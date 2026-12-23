import type {Platform} from '@/core/shared/platform';
import type {createAudienceService} from '@/core/features/audience/service';
import {canonicalEmail} from '@/core/features/audience/identity';
import {domainSpellings} from '@/core/features/audience/import-address';
import {createAudienceRepository} from '@/core/features/audience/repository';
import {sha256} from '@/core/shared/ids';
import {restrictionConnections,type RestrictionConnection} from './restriction-connections';
import {readMailchimpMembers,unsubscribeMailchimpMember} from './mailchimp-transport';

const failed='Mailchimp restriction synchronization failed. Retry before sending or disconnecting.';
// Restrictions written one by one in a single read, so a first connection finishes over several minutes instead of never.
const perRead=50,overlap=600_000;
const contactStatuses=`SELECT v.value AS key,c.email_status AS status FROM json_each(?) v
  LEFT JOIN contact_email_addresses e ON e.email=v.value JOIN contacts c ON c.id=COALESCE(e.contact_id,(SELECT id FROM contacts WHERE email=v.value))`;
async function note(platform:Platform,id:string,error:boolean,readAt=Date.now()) {
  await platform.database.$client.prepare(error
    ?'UPDATE incumbent_restriction_connections SET last_error=? WHERE id=?'
    :'UPDATE incumbent_restriction_connections SET last_error=NULL,last_success_at=? WHERE id=?')
    .bind(error?failed:readAt,id).run();
}
/** The ledger is the retry source. No recipient address or provider member mapping is retained.
 * A restriction read from one connection is already held there: writing it back would turn cleaned into unsubscribed. */
export async function writeRestriction(platform:Platform,destination:string,channel:'email'|'sms',readFrom?:string) {
  if(channel!=='email')return;
  for(const connection of await restrictionConnections(platform)) {
    if(connection.id===readFrom)continue;
    // Mailchimp can hold an accented domain in its other spelling. An address it does not hold changes nothing there.
    try {for(const spelling of domainSpellings(destination))await unsubscribeMailchimpMember(connection,spelling);}
    catch {await note(platform,connection.id,true);}
  }
}
export function createRestrictionSync(platform:Platform,audience:ReturnType<typeof createAudienceService>) {
  const repository=createAudienceRepository(platform.database);
  const db=platform.database.$client;
  /** One read answers for a whole audience, so 9,000 members stay within a request's database allowance. */
  const known=async(sql:string,values:string[])=>{
    const found:Array<{key:string;status?:string}>=[];
    for(let start=0;start<values.length;start+=5000)
      found.push(...(await db.prepare(sql).bind(JSON.stringify(values.slice(start,start+5000))).all<{key:string;status?:string}>()).results);
    return found;
  };
  async function synchronize(connection:RestrictionConnection,changedOnly:boolean) {
    const readAt=Date.now();
    // Handoffs ask for changes since the last clean read, with an overlap for clock differences.
    const read=await readMailchimpMembers(connection,changedOnly&&connection.readAt!==null?connection.readAt-overlap:undefined);
    const members=await Promise.all(read.map(async member=>{
      const destination=canonicalEmail(member.email_address),occurredAt=new Date(member.last_changed??NaN);
      if(!destination||!Number.isFinite(occurredAt.getTime()))throw new Error(failed);
      const hash=await sha256(`${platform.config.contactHashSalt}:${destination}`),restricted=['unsubscribed','cleaned'].includes(member.status);
      return {destination,occurredAt,hash,restricted,status:member.status,
        eventId:restricted?await sha256(`${connection.id}:${hash}:${member.status}:${occurredAt.getTime()}`):''};
    }));
    await repository.claimPortableRestrictions(platform.config.contactHashSalt,members.map(member=>member.destination));
    const hashes=members.map(member=>member.hash),keys=(rows:Array<{key:string}>)=>new Set(rows.map(row=>row.key));
    const seen=keys(await known('SELECT id AS key FROM incumbent_restriction_receipts WHERE id IN (SELECT value FROM json_each(?))',members.flatMap(member=>member.eventId||[])));
    const optedOut=keys(await known("SELECT destination_hash AS key FROM surviving_opt_outs WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?))",hashes));
    const suppressed=keys(await known("SELECT destination_hash AS key FROM contact_suppressions WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?))",hashes));
    const statuses=new Map((await known(contactStatuses,members.flatMap(member=>domainSpellings(member.destination)))).map(row=>[row.key,row.status]));
    // Mango can hold the member under the other spelling of an accented domain, and a stop holds only once every spelling has it.
    const held=(member:typeof members[number])=>domainSpellings(member.destination).every(spelling=>['unsubscribed','suppressed'].includes(statuses.get(spelling)??'unsubscribed'));
    // Hash-only replay custody prevents an unchanged old snapshot from
    // undoing a recipient's later confirmed resubscribe. It holds no address.
    const receipt=(rows:typeof members)=>db.prepare(`INSERT INTO incumbent_restriction_receipts(id,connection_id,occurred_at)
      SELECT json_extract(value,'$[0]'),?,json_extract(value,'$[1]') FROM json_each(?) WHERE 1 ON CONFLICT DO NOTHING`)
      .bind(connection.id,JSON.stringify(rows.map(member=>[member.eventId,member.occurredAt.getTime()]))).run();
    let incoming=0,outgoing=0;
    const fresh=members.filter(member=>member.restricted&&!seen.has(member.eventId));
    // A later delivery lifts a soft-bounce block, so it cannot stand in for an unsubscribe. Mailchimp showed that
    // unsubscribe before this connection; a later one can be Mango's own write of the block.
    const bouncing=keys(await known(`SELECT destination_hash AS key FROM (SELECT destination_hash,reason FROM surviving_opt_outs WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?1))
      UNION ALL SELECT destination_hash,cause FROM contact_suppressions WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?1)))
      GROUP BY destination_hash HAVING max(reason<>'three-consecutive-soft-bounces')=0`,fresh.filter(member=>member.status==='unsubscribed'&&member.occurredAt.getTime()<connection.connectedAt).map(member=>member.hash)));
    // An imported opt-out or suppression that still stands needs only its receipt.
    const standing=fresh.filter(member=>held(member)&&!bouncing.has(member.hash)&&(suppressed.has(member.hash)||member.status==='unsubscribed'&&optedOut.has(member.hash)));
    for(let start=0;start<standing.length;start+=5000)await receipt(standing.slice(start,start+5000));
    incoming+=standing.length;
    const already=new Set(standing),arriving=fresh.filter(member=>!already.has(member));
    for(const member of arriving.slice(0,perRead)) {
      const {destination,occurredAt,eventId}=member;
      if(member.status==='unsubscribed')await audience.recordChannelOptOut({destination,channel:'email',reason:'import-unsubscribed',occurredAt,stableId:eventId,readFrom:connection.id});
      else for(const [index,spelling] of domainSpellings(destination).entries())await audience.recordProviderSuppression({destination:spelling,channel:'email',cause:'import-cleaned-or-bounced',occurredAt,providerEventId:index?`${eventId}:${index}`:eventId,readFrom:connection.id});
      await receipt([member]);incoming++;
    }
    // A verified fresh resubscribe may supersede a recipient opt-out locally;
    // this restriction-only connection never sends subscribed state upstream.
    const leaving=members.filter(member=>!member.restricted&&(optedOut.has(member.hash)||suppressed.has(member.hash)
      ||['unsubscribed','suppressed'].includes(statuses.get(member.destination)??'')));
    for(const member of leaving.slice(0,perRead)) {await unsubscribeMailchimpMember(connection,member.destination);outgoing++;}
    // What is done stays done, and the next minute goes on; mail waits until nothing is left.
    if(arriving.length>perRead||leaving.length>perRead)throw new Error(failed);
    await note(platform,connection.id,false,readAt);
    return {incoming,outgoing};
  }
  /** changedOnly suits one handoff; an approval, a person's retry and each minute read the whole audience. */
  return async (changedOnly=false) => {
    const outcomes=[];
    for(const connection of await restrictionConnections(platform)) {
      try {outcomes.push({id:connection.id,...await synchronize(connection,changedOnly)});}
      catch {await note(platform,connection.id,true);throw new Error(failed);}
    }
    return outcomes;
  };
}
