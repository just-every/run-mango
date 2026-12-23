import {escapeHtml} from './email-html-policy';
import {bestsellerDays,catalogBlocks,catalogMarkers,decodeCatalogBlock,type CatalogHidden,type CatalogRenderings} from './catalog-blocks';

export type CatalogSkip='catalog-empty'|'catalog-unavailable'|'catalog-blocked';
/** What the shop gave for a letter's product blocks, and why an email prepared from it would not leave. */
export type CatalogReading={renderings:CatalogRenderings;skipped?:CatalogSkip};

const leftOut:Record<CatalogHidden['reason'],string>={
  deleted:'It, or the version of it that belongs here, is no longer in your shop.',
  unpublished:'It is not published in your shop.',
  'out-of-stock':'It is out of stock.',
  'link-host-not-allowed':'Its link or picture is on a site that Mango is not allowed to use in email.',
};
const missing:Record<CatalogSkip,string>={
  'catalog-empty':'None of the products for this place can be shown now.',
  'catalog-unavailable':'Products from your shop belong here. Mango could not read them from your shop just now, so it cannot show them.',
  'catalog-blocked':'Products from your shop belong here. Their details, a link or a picture did not pass Mango’s checks, so Mango cannot show them.',
};
export const catalogStops:Record<CatalogSkip,string>={
  'catalog-empty':'As your shop stands now, no reader gets this letter. A place for products would be empty, and the letter is set to be skipped then.',
  'catalog-unavailable':'Mango could not read your shop just now. A reader whose email is due while that is so does not get this letter.',
  'catalog-blocked':'As your shop stands now, no reader gets this letter. The details, a link or a picture of a product did not pass Mango’s checks.',
};
export const catalogReadAgain='Names, pictures, prices and stock are read again for each email as it is sent, so readers can get other values than these. A yes covers the chosen products, not their price.';

export const catalogReadAt=(reading:CatalogReading)=>Object.values(reading.renderings)[0]?.readAt;

/** The letter's products for the person who decides: what readers would get, and in the same place what they would not
 * get and why. Only for a page. An email is made from the reading itself. */
export function annotatedCatalog(emailBody:string,reading:CatalogReading):CatalogRenderings {
  return Object.fromEntries(catalogBlocks(emailBody).map(({key,state})=>{
    const value=reading.renderings[key];
    if(!value)return [key,noted([missing[reading.skipped??'catalog-unavailable']])];
    const notes=value.omitted.map(({title,reason})=>`Left out: ${title??(state.version===2?'a bestseller':'a product you chose')}. ${leftOut[reason]}`);
    if(!value.items.length){
      notes.unshift(state.version===2&&!value.omitted.length?`Your shop has no bestsellers in the orders recorded in the last ${bestsellerDays} days.`:missing['catalog-empty']);
      notes.push(state.empty==='skip'?'The letter is set to be skipped then, so no reader gets it.':'The letter goes out without this part.');
    }
    return [key,noted(notes,value)];
  }));
}
const label='Note for you, not part of the email:';
function noted(notes:string[],value?:CatalogRenderings[string]):CatalogRenderings[string] {
  const shown=value??{html:'',text:'',readAt:'',items:[],hidden:[],omitted:[],skip:false};
  if(!notes.length)return shown;
  const text=notes.join(' ');
  return {...shown,html:`${shown.html}<p><strong>${label}</strong> ${escapeHtml(text)}</p>`,text:[shown.text,`[${label} ${text}]`].filter(Boolean).join('\n\n')};
}

/** A letter's text where its products cannot be read: each block in words, never its marker. */
export const catalogInWords=(text:string)=>text.replace(catalogMarkers,(marker,key:string)=>{
  const state=decodeCatalogBlock(key);
  if(!state)return marker;
  const products=state.version===2?'Bestselling products':state.items.length===1?'1 product':`${state.items.length} products`;
  return `[${products} from your shop, shown when you open this request in Mango]`;
});
