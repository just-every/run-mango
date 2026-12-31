import {brevoContactRow,brevoSourceNames,isBrevoPreset} from './brevo-contacts';
import {isMailchimpPreset,mailchimpContactRow,mailchimpSourceNames} from './mailchimp-contacts';
import {kitContactRow,kitHoldsConfirmed,kitPreset} from './kit-contacts';
import type {ImportInput} from '../audience/import-types';
import {sha256} from '@/core/shared/ids';
import {planAttestations,type PlannedAttestation} from './incumbent-attestation';
import {plainPreset,type AttestationScope} from './incumbent-policy';
import {klaviyoListPreset,klaviyoListRow} from './klaviyo-list';
export const sourcePresets:Record<string,string>={beehiiv:'beehiiv',omnisend:'Omnisend',customerio:'Customer.io',activecampaign:'ActiveCampaign',klaviyo:'Klaviyo',[klaviyoListPreset]:'Klaviyo',[kitPreset]:'Kit'};
const key=(s:string)=>s.toLowerCase().replace(/[\s_-]/g,'');
Object.assign(sourcePresets,brevoSourceNames,mailchimpSourceNames);
/** Files that can only restrict: nothing in them needs a consent attestation. */
const restrictiveOnly=new Set(['brevo-blocklisted','mailchimp-unsubscribed','mailchimp-non-subscribed','mailchimp-cleaned']);
export function sourceIdentity(preset:string,name:string){return {sourceKey:preset+':'+name,sourceName:(sourcePresets[preset]??(preset==='mango'?'Mango audience export':'CSV'))+' — '+name};}
export const heldConsent=(preset:string)=>Object.hasOwn(sourcePresets,preset)&&!restrictiveOnly.has(preset);
/** Whether the file can call somebody subscribed, so that it needs the owner's word. Kit states each person's status in the file. */
export const asksOwner=(file:{preset:string;csv:string;mapping?:Record<string,string>})=>file.preset===plainPreset||heldConsent(file.preset)&&(file.preset!==kitPreset||kitHoldsConfirmed(file.csv,file.mapping?.status));
export async function csvAttestations(input:ImportInput,db:D1Database):Promise<PlannedAttestation[]> {
  const files=input.files.filter(asksOwner);
  if(!files.length)return [];
  // For a shop's own list the choice of columns is part of what the owner attests to.
  const digest=await sha256(JSON.stringify(files.map(f=>({name:f.name,preset:f.preset,csv:f.csv,
    ...(f.preset===plainPreset?{mapping:Object.entries(f.mapping??{}).sort()}:{} )}))));
  return planAttestations(files.map(f=>({name:f.name,...sourceIdentity(f.preset,f.name),provider:f.preset})),digest,(input.consent??{}) as AttestationScope,input.attestations??[],db);
}
/** An agent prepared these files, so the owner answers for every one of them, whatever its preset:
 * a file that carries its own consent record is still the agent's word until the owner confirms it. */
export const consentGroup=sourceIdentity;
export const agentAttestations=(files:{name:string;preset:string}[],digest:string,input:Pick<ImportInput,'consent'|'attestations'>,db:D1Database)=>
  planAttestations(files.map(f=>({name:f.name,...consentGroup(f.preset,f.name),provider:f.preset})),digest,(input.consent??{}) as AttestationScope,input.attestations??[],db);
const statuses:Record<string,string>={active:'subscribed',subscribed:'subscribed',unsubscribed:'unsubscribed',bounced:'suppressed','hard-bounced':'suppressed',cleaned:'suppressed',suppressed:'suppressed',complained:'suppressed',inactive:'non-subscribed',pending:'non-subscribed','non-subscribed':'non-subscribed',nonsubscribed:'non-subscribed',never_subscribed:'non-subscribed',never:'non-subscribed',unconfirmed:'non-subscribed'};
/** A tool's own word for a state where it means something else there. beehiiv says Inactive when a reader unsubscribed, or was taken off by hand. */
const ownStatuses:Record<string,Record<string,string>>={activecampaign:{'1':'subscribed','2':'unsubscribed','3':'suppressed','0':'non-subscribed'},beehiiv:{inactive:'unsubscribed'}};
const rank:Record<string,number>={subscribed:0,'non-subscribed':1,unsubscribed:2,suppressed:3};
const list=(value:string|undefined)=>{if(!value)return [];const parsed=value.trim().startsWith('[')?JSON.parse(value):value.split(/[;,]/);if(!Array.isArray(parsed)||parsed.some(v=>typeof v!=='string'))throw new Error('Source tags and lists must be names.');return [...new Set(parsed.map(v=>v.trim()).filter(Boolean))];};
/** Explicit source facts only. Missing and unfamiliar states never imply permission. */
export function csvSourceRow(preset:string,raw:Record<string,string>,mapped:Record<string,string>) {
  if(preset===klaviyoListPreset)return klaviyoListRow(raw,mapped);
  if(preset===kitPreset)return kitContactRow(raw,mapped);
  const fields=Object.fromEntries(Object.entries(raw).map(([name,value])=>[key(name),value]));
  if (isBrevoPreset(preset)) return brevoContactRow(preset,raw,mapped);
  const get=(...names:string[])=>names.map(n=>fields[key(n)]).find(v=>v?.trim())??'';
  const sourceStates=Object.entries(fields).filter(([name])=>['status','emailstatus','emailmarketingstatus','subscriptionstatus','subscriptionstate','emailconsent','emailconsentstatus',...(isMailchimpPreset(preset)?['marketingstatus']:[])].includes(name)).map(([,v])=>v.trim().toLowerCase().replace(/\s+/g,'-')).filter(Boolean);
  let status=sourceStates.length?'subscribed':'non-subscribed',unknown=false;
  for(const value of sourceStates){const state=ownStatuses[preset]?.[value]??statuses[value];if(!state){unknown=true;status=rank[status]>1?status:'non-subscribed';}else if(rank[state]>rank[status])status=state;}
  if(isMailchimpPreset(preset))return mailchimpContactRow(preset,raw,mapped,sourceStates.length?{status,unknown}:undefined,rank);
  const attributes=get('attributes','properties');let properties:Record<string,unknown>={...raw};
  if(attributes){const parsed=JSON.parse(attributes);if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new Error('Source attributes must be an object.');properties={...properties,...parsed};}
  return {status,unknown,warnings:[],smsStatus:undefined,values:{...mapped,email:mapped.email||get('email','email_address'),country:mapped.country||get('country','country_code'),display_name:mapped.display_name||get('name','full_name'),
    occurred_at:mapped.occurred_at||get('optin_time','consent_timestamp','email_consent_timestamp','subscribed_at'),confirmed_at:mapped.confirmed_at||get('confirm_time'),last_changed:mapped.last_changed||get('last_changed','updated_at'),
    source_properties_json:JSON.stringify(properties),source_tags_json:JSON.stringify(list(get('tags','tag'))),source_topics_json:JSON.stringify(list(get('lists','list_name','segments'))),source_status:sourceStates.join('; ')||'source-status-missing'}};
}
