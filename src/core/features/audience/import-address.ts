import {domainToUnicode} from 'node:url';
import type {D1Database} from '@/vendor/base/import-kit/src/d1/index';
import {sha256} from '@/core/shared/ids';
import {canonicalEmail} from './identity';
import type {NormalizedImportRow} from './import-normalize';
import {portableHash} from './portable-hashes';

/** The address in a cell, however a mail program or a sheet wrote it: "Ann <ann@example.com>", "<mailto:ann@example.com>",
 * in quotes, or with a stray comma or an invisible character. */
export function writtenAddress(value:string|undefined){
 if(!value||value.length>1000)return value;
 const text=value.normalize('NFC').replace(/\p{Cf}/gu,'').trim();
 return (/^[^<>＜＞]*[<＜]([^<>＜＞]+)[>＞][\s,;]*$/u.exec(text)?.[1]??text).trim()
  .replace(/^["'“‘(]+/u,'').replace(/^mailto:/iu,'').replace(/["'”’),;.]+$/u,'');
}

const accented=(email:string)=>/[^\x00-\x7f]|[@.]xn--/u.test(email);
const asciiDomain=(email:string)=>{const at=email.lastIndexOf('@')+1;try{return email.slice(0,at)+new URL(`http://${email.slice(at)}`).hostname;}catch{return email;}};
const unicodeDomain=(email:string)=>{const at=email.lastIndexOf('@')+1;return email.slice(0,at)+(domainToUnicode(email.slice(at))||email.slice(at));};
/** An address, and the same one with its accented domain written the other way. Both reach one mailbox, so a stop holds for both. */
export const domainSpellings=(email:string)=>accented(email)?[...new Set([email,asciiDomain(email),unicodeDomain(asciiDomain(email))])]:[email];
/** The spelling a mail provider takes: an accented domain as xn--. Mango keeps the address as the person's list had it. */
export const mailableAddress=(email:string)=>/@(?=.*[^\x00-\x7f])[\p{L}\p{M}\p{N}.-]+$/u.test(email)?asciiDomain(email):email;
/** Whether a provider's report names this address, in either spelling. */
export const sameMailbox=(a:unknown,b:string)=>a===b||typeof a==='string'&&domainSpellings(b).includes(a);
/** The cell as it was written, which is how an earlier import can have saved it. */
const cell=(row:NormalizedImportRow)=>{try{return canonicalEmail(row.values.email);}catch{return undefined;}};
/** Every other spelling under which Mango can hold this row's person: as the cell had it, in brackets, or with the
 * accented domain written the other way (bücher.example is also xn--bcher-kva.example). */
function otherSpellings(row:NormalizedImportRow){
 const plain=[row.email],raw=cell(row);
 if(accented(row.email))plain.push(asciiDomain(row.email),unicodeDomain(asciiDomain(row.email)),row.email.normalize('NFD'));
 const all=new Set(plain.flatMap(email=>[email,`<${email}>`,`<mailto:${email}>`]));
 if(raw)all.add(raw);
 all.delete(row.email);
 return [...all];
}
async function inParts<T>(db:D1Database,sql:string,values:Iterable<string>){
 const all=[...new Set(values)],found:T[]=[];
 for(let start=0;start<all.length;start+=5000)found.push(...(await db.prepare(sql).bind(JSON.stringify(all.slice(start,start+5000))).all<T>()).results);
 return found;
}
const stricter=(a:string|undefined,b:string|undefined)=>['suppressed','unsubscribed'].find(stop=>a===stop||b===stop);

/** One person, one stop, however a file spells the address. A row takes the spelling Mango already holds, or else the
 * first one in these files. A stop given under another spelling holds too, also when only its hash is left. Somebody
 * subscribed under the spelling the row takes has said so since, and stays. */
export async function useHeldSpelling(db:D1Database,rows:NormalizedImportRow[],salt:string){
 const written=rows.filter(row=>row.email&&!row.ledger);
 if(!written.length)return;
 const others=new Map(written.map(row=>[row,otherSpellings(row)])),spellings=(row:NormalizedImportRow)=>[row.email,...others.get(row)!];
 const held=new Map<string,string>();
 for(const {email,status} of await inParts<{email:string;status:string}>(db,`SELECT email,channel_status AS status FROM contact_email_addresses WHERE email IN (SELECT value FROM json_each(?1))
  UNION SELECT email,email_status FROM contacts WHERE email IN (SELECT value FROM json_each(?1))`,written.flatMap(spellings)))
  held.set(email,stricter(held.get(email),status)??status);
 // Most rows have one spelling, and a stop kept for that one is found by its own hash (import-state).
 const hashes=new Map<string,string>(),kept=new Map<string,string>();
 const respelled=[...new Set(written.filter(row=>accented(row.email)||cell(row)!==row.email).flatMap(spellings))];
 const salted=await Promise.all(respelled.map(email=>sha256(`${salt}:${email}`)));
 respelled.forEach((email,index)=>{hashes.set(salted[index],email);hashes.set(portableHash(email),email);});
 for(const {hash,status} of await inParts<{hash:string;status:string}>(db,`SELECT destination_hash AS hash,'unsubscribed' AS status FROM surviving_opt_outs WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?1))
  UNION SELECT destination_hash,'suppressed' FROM contact_suppressions WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?1))`,hashes.keys())){
  const email=hashes.get(hash)!;kept.set(email,stricter(kept.get(email),status)!);
 }
 // A Mango export in the same import counts as held already: its contacts, and the stops it keeps only as a hash.
 for(const row of rows){
  if(row.ledger&&row.email)held.set(row.email,stricter(held.get(row.email),row.status)??held.get(row.email)??row.status);
  const email=row.optOuts&&hashes.get(row.optOuts.hash);if(email)kept.set(email,stricter(kept.get(email),row.status)??row.status);
 }
 const first=new Map<string,string>(),key=(email:string)=>accented(email)?asciiDomain(email):email;
 for(const row of written)if(!first.has(key(row.email)))first.set(key(row.email),row.email);
 for(const row of written){
  const all=spellings(row),here=all.filter(email=>held.has(email));
  if(!held.has(row.email))row.email=here.find(email=>stricter(held.get(email),undefined))??here[0]??first.get(key(row.email))!;
  if(held.get(row.email)==='subscribed')continue;
  const stop=all.filter(email=>email!==row.email).reduce<string|undefined>((found,email)=>stricter(found,stricter(held.get(email),kept.get(email))),undefined);
  if(!stop||stricter(row.status,undefined)===stricter(row.status,stop))continue;
  row.status=stop;row.warnings.push('This person stopped your email under another spelling of the address. The stop is kept.');
 }
}
