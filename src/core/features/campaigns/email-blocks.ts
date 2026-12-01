import {editableBranch, hasConditionalEmail, readConditionalEmail, writeConditionalBlock, type ConditionalRule} from './conditional-email';
import {catalogBlocks} from './catalog-blocks';
import {productGridContent,socialLinksContent,readSocialLinks,readGridProducts} from './email-promo-blocks';
import {parseFragment,serializeOuter,type DefaultTreeAdapterTypes as Tree} from 'parse5';
import {applyMobileSettings,mobileEnvelope,mobileClass,type MobileBlock} from './email-mobile';
import {protectAuthoringTokens} from './authoring-tokens';
export const blockKinds=['text','image','button','columns','spacer','divider','header','footer','product','product-grid','social-links'] as const;
export type BlockKind=typeof blockKinds[number];
export type EditorBlock={id:string;html:string;mobile?:Omit<MobileBlock,'block'>;condition?:ConditionalRule;fallback?:string};
export const escapeBlock=(value:string)=>value.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function blockTextHtml(value:string) {
  const tokens = protectAuthoringTokens(value);
  return tokens.restore(escapeBlock(tokens.html).replaceAll('\n','<br>'));
}
export const emailButton=(href:string,label:string)=>`<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:12px;background-color:#000000;border-radius:6px;color:#ffffff;font-size:16px"><a href="${escapeBlock(href)}" style="color:#ffffff;text-decoration:none">${escapeBlock(label)}</a></td></tr></table>`;
const table=(content:string,padding=16)=>`<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:${padding}px;text-align:left;background-color:#ffffff;color:#000000;font-size:16px">${content}</td></tr></table>`;
export function blockContent(kind:BlockKind):string{
  switch(kind){
    case 'product-grid':return productGridContent(Array.from({length:6},()=>blockContent('product')));
    case 'social-links':return socialLinksContent([{network:0,path:'',src:'',alt:'Instagram'}]);
    case 'image':return '<img src="" width="" height="" alt="">';
    case 'button':return emailButton('','');
    case 'header':return '<h1>Write your heading.</h1>';
    case 'footer':return '<h6 style="font-size:16px">Thank you for reading.</h6>';
    case 'product':return '<img src="" width="" height="" alt=""><h3></h3><p></p><p></p><a href=""></a>';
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
  const conditional=hasConditionalEmail(source)?readConditionalEmail(source,true):undefined;
  if(conditional?.issues.length)throw new Error(conditional.issues.join(' '));
  const parsed=conditional?.fragment??parseFragment(envelope.body,{sourceCodeLocationInfo:true});
  const mains=new Map(conditional?.blocks.map(block=>[block.main,block]));
  const fallbacks=new Set(conditional?.blocks.map(block=>block.otherwise));
  let index=0;
  return parsed.childNodes.flatMap(node=>{
    const at=node.sourceCodeLocation;
    const written=at?(conditional?.markup??envelope.body).slice(at.startOffset,at.endOffset):serializeOuter(node);
    let html=conditional?.restore(written)??written;
    const blockIndex='tagName'in node?index++:undefined;
    if('tagName'in node&&fallbacks.has(node))return [];
    const branch='tagName'in node?mains.get(node):undefined;
    if(branch&&conditional)html=editableBranch(branch.main,conditional.restore);
    const setting=blockIndex===undefined?undefined:envelope.settings.find(row=>row.block===blockIndex);
    if(setting)html=html.replace(' class="'+mobileClass(setting.block)+'"','');
    const {block:_block,...mobile}=setting??{block:0};
    return [{id:crypto.randomUUID(),html,...(setting?{mobile}:{}),...(branch&&conditional?{condition:branch.rule,
      fallback:branch.otherwise?editableBranch(branch.otherwise,conditional.restore):undefined}:{})}];
  });
}
export function writeEmailBlocks(blocks:EditorBlock[]){
  let index=0;const settings:MobileBlock[]=[];
  const html=blocks.map(block=>{
    if(parseFragment(block.html).childNodes.some(node=>'tagName'in node)){
      if(block.mobile)settings.push({...block.mobile,block:index});
      index+=block.condition&&block.fallback!==undefined?2:1;
    }
    return block.condition?writeConditionalBlock(block.html,block.condition,block.fallback):block.html;
  }).join('');return settings.length?applyMobileSettings(html,settings):html;
}
export function blockInfo(block:EditorBlock){
  const tokens=protectAuthoringTokens(block.html);
  const nodes=descendants(parseFragment(tokens.html)),cell=nodes.find(node=>node.tagName==='td');
  const content=cell?.childNodes.map(node=>serializeOuter(node)).join('')??tokens.html;
  const childTables=cell?.childNodes.filter((node):node is Tree.Element=>'tagName'in node&&node.tagName==='table')??[];
  const kind:BlockKind=catalogBlocks(content).at(0)?.state.layout??(readGridProducts(content).length===6&&nodes.filter(node=>node.tagName==='h3').length===6?'product-grid':readSocialLinks(content).length>0&&readSocialLinks(content).length===nodes.filter(node=>node.tagName==='a').length?'social-links':childTables.some(node=>node.attrs.some(attr=>attr.name==='align'&&attr.value==='left'))?'columns':childTables.length===1&&/<a\b/.test(content)&&!/<img\b|<p\b/.test(content)?'button':/<table/.test(content)?'columns':/<h1\b/.test(content)?'header':/<h6\b/.test(content)?'footer':/<img\b/.test(content)?/<h3\b/.test(content)?'product':'image':/<a\b/.test(content)&&!/<p\b/.test(content)?'button':/<hr\b/.test(content)?'divider':/^<br\s*\/?>(?:\s*)$/.test(content)?'spacer':'text');
  const style=cell?.attrs.find(attr=>attr.name==='style')?.value??'';
  const values=Object.fromEntries(style.split(';').map(part=>part.split(':').map(value=>value.trim())).filter(part=>part.length===2));
  const columns=cell?.childNodes.filter((node):node is Tree.Element=>'tagName'in node&&node.tagName==='table').map(node=>{const td=descendants(node).find(child=>child.tagName==='td');return td?.childNodes.map(child=>serializeOuter(child)).join('')??'';})??[];
  return {kind,content:tokens.restore(content),padding:Number.parseInt(values.padding??'0',10),alignment:values['text-align']??'left',background:values['background-color']??'#ffffff',columns:columns.map(value=>tokens.restore(value))};
}
export function patchBlock(block:EditorBlock,update:{content?:string;padding?:number;alignment?:string;background?:string}){
  const tokens=protectAuthoringTokens(block.html);
  const fragment=parseFragment(tokens.html),cell=descendants(fragment).find(node=>node.tagName==='td');
  if(!cell)return {...block,html:update.content??block.html};
  const replacement=update.content===undefined?undefined:protectAuthoringTokens(update.content,false,tokens.html);
  if(replacement){const body=parseFragment(replacement.html);cell.childNodes=body.childNodes;for(const child of cell.childNodes)child.parentNode=cell;}
  const old=cell.attrs.find(attr=>attr.name==='style');
  const values=new Map((old?.value??'').split(';').map(part=>part.split(':').map(value=>value.trim())).filter((part):part is [string,string]=>part.length===2));
  if(update.padding!==undefined)values.set('padding',update.padding+'px');if(update.alignment)values.set('text-align',update.alignment);if(update.background)values.set('background-color',update.background);
  cell.attrs=cell.attrs.filter(attr=>attr.name!=='style');cell.attrs.push({name:'style',value:[...values].map(([name,value])=>name+':'+value).join(';')});
  const html=fragment.childNodes.map(node=>serializeOuter(node)).join('');
  return {...block,html:replacement?.restore(tokens.restore(html))??tokens.restore(html)};
}
