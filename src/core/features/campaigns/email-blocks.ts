import {catalogBlocks} from './catalog-blocks';
import {productGridContent,socialLinksContent,readSocialLinks,readGridProducts} from './email-promo-blocks';
import {defaultTreeAdapter,parseFragment,serializeOuter,type DefaultTreeAdapterTypes as Tree} from 'parse5';
import {applyMobileSettings,mobileEnvelope,mobileClass,type MobileBlock} from './email-mobile';
import {couponAttribute,couponFields,type CouponFields} from './email-coupon';
export const blockKinds=['text','image','button','columns','spacer','divider','header','footer','product','product-grid','social-links','coupon'] as const;
export type BlockKind=typeof blockKinds[number];
export type EditorBlock={id:string;html:string;mobile?:Omit<MobileBlock,'block'>};
export const escapeBlock=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export const emailButton=(href:string,label:string)=>`<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:12px;background-color:#000000;border-radius:6px;color:#ffffff;font-size:16px"><a href="${escapeBlock(href)}" style="color:#ffffff;text-decoration:none">${escapeBlock(label)}</a></td></tr></table>`;
const table=(content:string,padding=16)=>`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:${padding}px;text-align:left;background-color:#ffffff;color:#000000;font-size:16px">${content}</td></tr></table>`;
export function couponContent(fields: CouponFields) {
  const rows = couponFields.map(([key, label]) => {
    const tag = key === 'code' ? 'strong' : 'span';
    const value = escapeBlock(fields[key]).replaceAll('\n', '<br>');
    return `<p>${label}: <${tag}>${value}</${tag}></p>`;
  });
  return `<div ${couponAttribute}="static">${rows.join('')}</div>`;
}
export function blockContent(kind:BlockKind):string{
  switch(kind){
    case 'product-grid':return productGridContent(Array.from({length:6},()=>blockContent('product')));
    case 'social-links':return socialLinksContent([{network:0,path:'',src:'',alt:'Instagram'}]);
    case 'image':return '<img src="" width="" height="" alt="">';
    case 'button':return emailButton('','');
    case 'header':return '<h1>Write your heading.</h1>';
    case 'footer':return '<h6 style="font-size:16px">Thank you for reading.</h6>';
    case 'product':return '<img src="" width="" height="" alt=""><h3></h3><p></p><p></p><a href=""></a>';
    case 'coupon':return couponContent({code:'',discount:'',expiry:'',terms:''});
    case 'spacer':return '<br>';
    case 'divider':return '<hr>';
    case 'columns':return columnsContent([blockContent('product'),blockContent('button')]);
    default:return '<p>Write your newsletter.</p>';
  }
}
export const columnsContent=(columns:string[])=>columns.map(content=>`<table role="presentation" align="left" width="${Math.floor(560/columns.length)}" cellpadding="0" cellspacing="0" border="0" style="width:${Math.floor(560/columns.length)}px;max-width:100%"><tr><td style="padding:8px;color:#000000;font-size:16px">${content}</td></tr></table>`).join('');
export const newEmailBlock=(kind:BlockKind):EditorBlock=>({id:crypto.randomUUID(),html:table(blockContent(kind)),...(kind==='columns'?{mobile:{orientation:'stack-columns' as const,contentCell:true as const}}:{})});
const descendants=(node:Tree.ParentNode):Tree.Element[]=>node.childNodes.flatMap(child=>'tagName'in child?[child,...descendants(child)]:[]);
export function readEmailBlocks(source:string):EditorBlock[]{
  const envelope=mobileEnvelope(source);if(envelope.issues.length)throw new Error(envelope.issues.join(' '));
  const parsed=parseFragment(envelope.body,{sourceCodeLocationInfo:true});let index=0;
  return parsed.childNodes.map(node=>{
    const at=node.sourceCodeLocation;
    let html=at?envelope.body.slice(at.startOffset,at.endOffset):serializeOuter(node);
    const blockIndex='tagName'in node?index++:undefined;
    const setting=blockIndex===undefined?undefined:envelope.settings.find(row=>row.block===blockIndex);
    if(setting)html=html.replace(' class="'+mobileClass(setting.block)+'"','');
    const {block:_block,...mobile}=setting??{block:0};
    return {id:crypto.randomUUID(),html,...(setting?{mobile}:{})};
  });
}
export function writeEmailBlocks(blocks:EditorBlock[]){
  let index=0;const settings:MobileBlock[]=[];
  for(const block of blocks)if(parseFragment(block.html).childNodes.some(node=>'tagName'in node)){if(block.mobile)settings.push({...block.mobile,block:index});index++;}
  const html=blocks.map(block=>block.html).join('');return settings.length?applyMobileSettings(html,settings):html;
}
export function blockInfo(block:EditorBlock){
  const fragment=parseFragment(block.html),nodes=descendants(fragment),cell=nodes.find(node=>node.tagName==='td');
  const content=cell?.childNodes.map(node=>serializeOuter(node)).join('')??block.html;
  const childTables=cell?.childNodes.filter((node):node is Tree.Element=>'tagName'in node&&node.tagName==='table')??[];
  const couponNodes = (cell ?? fragment).childNodes.filter(node => !defaultTreeAdapter.isTextNode(node) || node.value.trim());
  const coupon = couponNodes.length === 1 && defaultTreeAdapter.isElementNode(couponNodes[0])
    && couponNodes[0].tagName === 'div' && couponNodes[0].attrs.some(attr => attr.name === couponAttribute && attr.value === 'static');
  const kind:BlockKind=coupon?'coupon':catalogBlocks(content).at(0)?.state.layout??(readGridProducts(content).length===6&&nodes.filter(node=>node.tagName==='h3').length===6?'product-grid':readSocialLinks(content).length>0&&readSocialLinks(content).length===nodes.filter(node=>node.tagName==='a').length?'social-links':childTables.some(node=>node.attrs.some(attr=>attr.name==='align'&&attr.value==='left'))?'columns':childTables.length===1&&/<a\b/.test(content)&&!/<img\b|<p\b/.test(content)?'button':/<table/.test(content)?'columns':/<h1\b/.test(content)?'header':/<h6\b/.test(content)?'footer':/<img\b/.test(content)?/<h3\b/.test(content)?'product':'image':/<a\b/.test(content)&&!/<p\b/.test(content)?'button':/<hr\b/.test(content)?'divider':/^<br\s*\/?>(?:\s*)$/.test(content)?'spacer':'text');
  const style=cell?.attrs.find(attr=>attr.name==='style')?.value??'';
  const values=Object.fromEntries(style.split(';').map(part=>part.split(':').map(value=>value.trim())).filter(part=>part.length===2));
  const columns=cell?.childNodes.filter((node):node is Tree.Element=>'tagName'in node&&node.tagName==='table').map(node=>{const td=descendants(node).find(child=>child.tagName==='td');return td?.childNodes.map(child=>serializeOuter(child)).join('')??'';})??[];
  return {kind,content,padding:Number.parseInt(values.padding??'0',10),alignment:values['text-align']??'left',background:values['background-color']??'#ffffff',columns};
}
export function patchBlock(block:EditorBlock,update:{content?:string;padding?:number;alignment?:string;background?:string}){
  const fragment=parseFragment(block.html),cell=descendants(fragment).find(node=>node.tagName==='td');
  if(!cell)return {...block,html:update.content??block.html};
  if(update.content!==undefined){const body=parseFragment(update.content);cell.childNodes=body.childNodes;for(const child of cell.childNodes)child.parentNode=cell;}
  const old=cell.attrs.find(attr=>attr.name==='style');
  const values=new Map((old?.value??'').split(';').map(part=>part.split(':').map(value=>value.trim())).filter((part):part is [string,string]=>part.length===2));
  if(update.padding!==undefined)values.set('padding',update.padding+'px');if(update.alignment)values.set('text-align',update.alignment);if(update.background)values.set('background-color',update.background);
  cell.attrs=cell.attrs.filter(attr=>attr.name!=='style');cell.attrs.push({name:'style',value:[...values].map(([name,value])=>name+':'+value).join(';')});
  return {...block,html:fragment.childNodes.map(node=>serializeOuter(node)).join('')};
}
