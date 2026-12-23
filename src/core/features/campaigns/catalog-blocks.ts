import {parseFragment,serialize,type DefaultTreeAdapterTypes as Tree} from 'parse5';
import {z} from 'zod';
import {generateMobileStyle,mobileClass,mobileEnvelope,mobileDocument} from './email-mobile';
const reference=z.object({productId:z.string().regex(/^gid:\/\/shopify\/Product\/\d+$/),variantId:z.string().regex(/^gid:\/\/shopify\/ProductVariant\/\d+$/)}).strict();
export const catalogGridLimit=6;
export const bestsellerDays=90;
const catalogFields={provider:z.literal('shopify'),empty:z.enum(['hide','skip'])};
const chosenBlock=z.object({version:z.literal(1),provider:catalogFields.provider,layout:z.enum(['product','product-grid']),empty:catalogFields.empty,items:z.array(reference).min(1).max(catalogGridLimit)}).strict().refine(value=>value.layout!=='product'||value.items.length===1,'A product block chooses one product.');
const bestsellerBlock=z.object({version:z.literal(2),...catalogFields,layout:z.literal('product-grid'),source:z.literal('bestsellers')}).strict();
export const catalogBlockSchema=z.discriminatedUnion('version',[chosenBlock,bestsellerBlock]);
export type CatalogBlock=z.infer<typeof catalogBlockSchema>;
export type CatalogReference=z.infer<typeof reference>;
export type CatalogHidden=CatalogReference & {reason:'deleted'|'unpublished'|'out-of-stock'|'link-host-not-allowed'};
/** `omitted` names what `hidden` left out, for the person who decides. A product that is gone has no title. */
export type CatalogRendering={html:string;text:string;readAt:string;items:Array<{productId:string;variantId:string;title:string;price:string;compareAtPrice:string|null;image:string|null;url:string}>;hidden:CatalogHidden[];omitted:Array<{title:string|null;reason:CatalogHidden['reason']}>;skip:boolean};
export type CatalogRenderings=Record<string,CatalogRendering>;
export class CatalogUnavailable extends Error {constructor(){super('The chosen catalog values are unavailable. Sync the connected catalog and try again.');}}
export const encodeCatalogBlock=(input:CatalogBlock)=>btoa(JSON.stringify(catalogBlockSchema.parse(input)));
export function decodeCatalogBlock(value:string):CatalogBlock|undefined {
  if(value.length>8192||!/^[A-Za-z0-9+/]+={0,2}$/.test(value))return;
  try{const parsed=catalogBlockSchema.parse(JSON.parse(atob(value)));return encodeCatalogBlock(parsed)===value?parsed:undefined;}catch{return;}
}
const elements=(node:Tree.ParentNode):Tree.Element[]=>node.childNodes.flatMap(child=>'tagName'in child?[child,...elements(child)]:[]);
export function catalogBlocks(source:string){
  if(!source.includes('data-mango-catalog'))return [];
  return elements(parseFragment(mobileEnvelope(source).body)).flatMap(node=>{const key=node.attrs.find(attr=>attr.name==='data-mango-catalog')?.value;if(!key)return [];const state=decodeCatalogBlock(key);if(!state)throw new CatalogUnavailable();return [{key,state}];});
}
export function catalogBlockContent(state:CatalogBlock){return `<div data-mango-catalog="${encodeCatalogBlock(state)}"></div>`;}
export const catalogTextMarker=(key:string)=>'MANGO_CATALOG_'+key;
export const catalogMarkers=/MANGO_CATALOG_([A-Za-z0-9+/]+={0,2})/g;
function emptyGridWrapper(node:Tree.Element,fragment:Tree.DocumentFragment){
  let current=node;
  // The builder wraps each block in a one-cell presentation table.
  for(const tag of ['td','tr','tbody','table']){
    const parent=current.parentNode;
    if(!parent||!('tagName' in parent)||parent.tagName!==tag||parent.childNodes.length!==1)return node;
    current=parent;
  }
  return current.parentNode===fragment?current:node;
}
/** Expand only typed placeholder elements, after ordinary personalization has
 * rendered, so catalog titles can never introduce managed or contact tokens. */
export function insertCatalogHtml(source:string,renderings:CatalogRenderings,retainBlocks=false){
  const envelope=mobileEnvelope(source),fragment=parseFragment(envelope.body);
  const removedClasses=new Set<string>();
  for(const node of elements(fragment)){
    const key=node.attrs.find(attr=>attr.name==='data-mango-catalog')?.value;if(!key||!node.parentNode)continue;
    const value=renderings[key];if(!value)throw new CatalogUnavailable();
    const replaced=!retainBlocks&&!value.html&&decodeCatalogBlock(key)?.version===2?emptyGridWrapper(node,fragment):node;
    const parent=replaced.parentNode!,index=parent.childNodes.indexOf(replaced);
    if(!retainBlocks&&!value.html){
      for(const element of [replaced,...elements(replaced)])for(const attr of element.attrs)if(attr.name==='class')removedClasses.add(attr.value);
    }
    const children=parseFragment(value.html).childNodes;
    for(const child of children)child.parentNode=parent;
    if(retainBlocks){node.childNodes=children;for(const child of children)child.parentNode=node;}
    else parent.childNodes.splice(index,1,...children);
  }
  const style=removedClasses.size?generateMobileStyle(envelope.settings.filter(row=>!removedClasses.has(mobileClass(row.block)))):envelope.style;
  return mobileDocument(serialize(fragment),style);
}
/** Used only for link inspection and byte accounting, never as a second
 * personalization pass over recipient or catalog values. */
export function catalogTextValues(source:string,values:CatalogRenderings){return source.replace(catalogMarkers,(match,key:string)=>decodeCatalogBlock(key)?values[key]?.text??match:match);}
