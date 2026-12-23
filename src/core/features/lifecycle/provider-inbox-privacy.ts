import {canonicalEmail,canonicalPhone} from '@/core/features/audience/identity';
import {domainSpellings} from '@/core/features/audience/import-address';
import {sha256} from '@/core/shared/ids';
import type {ProviderFact,Channel} from './types';
/** Unmatched late provider events must not reintroduce an erased address. Keep
 * verified replay evidence without readable destinations or provider references;
 * ordinary facts for a current contact retain their existing diagnostic detail. */
export async function privateInboxFact(db:D1Database,salt:string,provider:string,channel:Channel,fact:ProviderFact):Promise<ProviderFact>{
  const raw=typeof fact.detail.destination==='string'?fact.detail.destination:'';
  const named=channel==='email'?canonicalEmail(raw):canonicalPhone(raw);
  const known=named?await db.prepare(channel==='email'
    ?'SELECT email AS held FROM contact_email_addresses WHERE email IN (SELECT value FROM json_each(?1)) ORDER BY email=?2 DESC LIMIT 1'
    :'SELECT phone_e164 AS held FROM contact_phones WHERE phone_e164 IN (SELECT value FROM json_each(?1)) ORDER BY phone_e164=?2 DESC LIMIT 1')
    .bind(JSON.stringify(channel==='email'?domainSpellings(named):[named]),named).first<{held:string}>():null;
  // The spelling Mango holds, so that erasing the person also finds this record.
  const destination=known?.held??named;
  const keyword=['stop','stopall','optout','revoke','unsubscribe','cancel','end','quit','start','unstop','yes','help','info'].includes(String(fact.detail.action).toLowerCase())?String(fact.detail.action).toLowerCase():undefined;
  if(known)return {...fact,detail:{...fact.detail,destinationHash:await sha256(`${salt}:${destination}`),...(fact.kind==='sms-reply'?{action:keyword}:{})}};
  return {identity:await sha256(`${salt}:provider-event:${provider}:${fact.identity}`),kind:fact.kind,occurredAt:fact.occurredAt,payloadDigest:fact.payloadDigest,
    detail:{...(destination?{destinationHash:await sha256(`${salt}:${destination}`)}:{}),hard:fact.detail.hard===true,action:keyword,providerEvent:fact.kind}};
}
