import {liveCatalogValues,CatalogBlocked} from '@/core/features/campaigns/catalog-values';
import {catalogBlocks,catalogBlockContent} from '@/core/features/campaigns/catalog-blocks';
import type {CatalogReading} from '@/core/features/campaigns/catalog-notes';
import {messageDestinationInspector} from '@/core/features/campaigns/destination-inspection';
import type {Platform} from '@/core/shared/platform';
import {inspectRevisionLinks,type LinkCheckInput} from './link-checks';

/** The products an email carries and whether it may leave with them, read from the connected shop. Every email is
 * prepared from this, and the approval page shows the same reading. */
export async function deliveryCatalog(platform:Platform,revision:LinkCheckInput['revision'],now:Date):Promise<CatalogReading> {
  const inspect=await messageDestinationInspector(platform);
  let renderings;
  try{renderings=await liveCatalogValues(platform,revision.emailBody,now,inspect);}
  catch(error){return {renderings:{},skipped:error instanceof CatalogBlocked?'catalog-blocked':'catalog-unavailable'};}
  if(Object.values(renderings).some(value=>value.skip))return {renderings,skipped:'catalog-empty'};
  if((await inspectRevisionLinks({revision,links:[]},platform,{inspect,catalog:renderings})).some(row=>!row.inspection.ok))return {renderings,skipped:'catalog-blocked'};
  return {renderings};
}

// A letter is read from the shop one call after another. The person who decides never waits longer than this for all of them.
const shownWithinMs=8000;
/** The same reading for a person who only looks. It checks the products' own links and pictures and leaves the other
 * links of the letter alone, which the approval checks inspect. A shop that is too slow counts as one that does not answer. */
export async function shownDeliveryCatalog(platform:Platform,emailBody:string):Promise<CatalogReading> {
  let timer:ReturnType<typeof setTimeout>|undefined;
  const late=new Promise<CatalogReading>(resolve=>{timer=setTimeout(()=>resolve({renderings:{},skipped:'catalog-unavailable'}),shownWithinMs);});
  try{return await Promise.race([late,deliveryCatalog(platform,
    {emailBody:catalogBlocks(emailBody).map(block=>catalogBlockContent(block.state)).join(''),emailText:'',smsBody:''},new Date())]);}
  finally{clearTimeout(timer);}
}
