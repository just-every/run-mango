import {parseFragment,type DefaultTreeAdapterTypes as Tree} from 'parse5';
import {blockTextHtml,emailButton,escapeBlock,type BlockKind} from './email-blocks';
import {protectAuthoringTokens} from './authoring-tokens';
const descendants=(node:Tree.ParentNode):Tree.Element[]=>node.childNodes.flatMap(child=>'tagName'in child?[child,...descendants(child)]:[]);
const text=(node:Tree.ChildNode):string=>'value'in node?node.value:'childNodes'in node?node.childNodes.map(text).join(''):'';
export type BlockFields={text:string;title:string;price:string;description:string;src:string;alt:string;width:string;height:string;href:string;label:string};
export function readBlockFields(html:string):BlockFields{
  const tokens=protectAuthoringTokens(html);
  const fragment=parseFragment(tokens.html),nodes=descendants(fragment),image=nodes.find(node=>node.tagName==='img'),anchor=nodes.find(node=>node.tagName==='a'),paragraphs=nodes.filter(node=>node.tagName==='p');
  const attr=(node:Tree.Element|undefined,name:string)=>tokens.restore(node?.attrs.find(attr=>attr.name===name)?.value??'');
  const content=(node?:Tree.ParentNode)=>tokens.restore(node?.childNodes.map(text).join('')??'');
  return {text:content(fragment),title:content(nodes.find(node=>node.tagName==='h3')),price:paragraphs.length>1?content(paragraphs[0]):'',description:content(paragraphs[paragraphs.length>1?1:0]),src:attr(image,'src'),alt:attr(image,'alt'),width:attr(image,'width'),height:attr(image,'height'),href:attr(anchor,'href'),label:content(anchor)};
}
export function writeBlockFields(kind:BlockKind,fields:BlockFields){
  const e=escapeBlock,image=`<img src="${e(fields.src)}" width="${e(fields.width)}" height="${e(fields.height)}" alt="${e(fields.alt)}">`,button=`<a href="${e(fields.href)}">${e(fields.label)}</a>`;
  switch(kind){
    case 'image':return image;
    case 'button':return emailButton(fields.href,fields.label);
    case 'header':return '<h1>'+blockTextHtml(fields.text)+'</h1>';
    case 'footer':return '<h6 style="font-size:16px">'+blockTextHtml(fields.text)+'</h6>';
    case 'product':return image+'<h3>'+blockTextHtml(fields.title)+'</h3><p>'+blockTextHtml(fields.price)+'</p><p>'+blockTextHtml(fields.description)+'</p>'+button;
    case 'spacer':return '<br>';
    case 'divider':return '<hr>';
    case 'text':return '<p>'+blockTextHtml(fields.text)+'</p>';
    case 'product-grid':case 'social-links':throw new Error('Use the specialised block editor.');
    case 'columns':throw new Error('Column content uses the column editor.');
  }
}
