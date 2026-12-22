import {useRef,useState} from 'react';
import {useLoaderData} from '@tanstack/react-router';
import {hasPermission} from '@/core/features/auth/permissions';
import {useResource} from '@/core/app/client/lib/use-resource';
import {requestJson} from '@/core/app/client/lib/api';
import {LoadState} from '@/core/app/client/ui/layout';
import {flowDraftLimits,nodeKinds,validateGraph,type FlowGraph,type NodeKind} from './graph';
import {WelcomePanel} from './welcome-panel';
import {CustomerReasonsPanel} from './customer-reasons-panel';
import {FlowStarterLibraryPanel} from './starter-library-panel';
import './styles.css';
const initial:FlowGraph={name:'Welcome flow',trigger:'Contact confirms an email subscription',nodes:[{id:'trigger',kind:'trigger',label:'Subscription confirmed',next:[]}]};
function FlowTemplatePicker({value,busy,onSelect}:{value:string;busy:boolean;onSelect:(id:string)=>Promise<void>}){
  const {data,error,reload}=useResource<{templates:Array<{id:string;name:string}>}>('/api/flow-drafts/templates');
  return <><label>Library template<select value={value} disabled={busy||!data} onChange={event=>void onSelect(event.target.value)}><option value="">Choose a library template</option>{data?.templates.map(template=><option key={template.id} value={template.id}>{template.name}</option>)}</select></label>{error?<p role="alert">The template library is unavailable. <button type="button" className="secondary-action" onClick={()=>void reload()}>Try again</button></p>:null}</>;
}
export function FlowsPage(){
  const operator=useLoaderData({from:'/app'}),write=hasPermission(operator.role,'draft.write');
  const {data,error,reload}=useResource<{revisions:Array<{id:string;name:string;graph:FlowGraph}>}>('/api/flow-drafts');
  const [graph,setGraph]=useState<FlowGraph>(initial),[kind,setKind]=useState<NodeKind>('email'),[selected,setSelected]=useState('trigger'),[zoom,setZoom]=useState(1),[notice,setNotice]=useState(''),[errors,setErrors]=useState<string[]>([]),[busy,setBusy]=useState(false);
  const canvas=useRef<HTMLDivElement>(null),drag=useRef<{x:number;y:number;left:number;top:number}|undefined>(undefined);
  const flowName=useRef<HTMLInputElement>(null);
  const node=graph.nodes.find(n=>n.id===selected), email=node?.email;
  const patch=(update:Partial<FlowGraph['nodes'][number]>)=>setGraph({...graph,nodes:graph.nodes.map(n=>n.id===selected?{...n,...update}:n)});
  const loadDraft=(draft:FlowGraph,message:string)=>{
    setGraph(draft);
    setSelected(draft.nodes.find(node=>node.kind==='trigger')?.id ?? draft.nodes[0].id);
    setErrors([]);
    setNotice(message);
  };
  const save=async()=>{const issues=validateGraph(graph);setErrors(issues);setNotice('');if(issues.length)return;setBusy(true);
    try{const response=await requestJson<{revisionId?:string;errors?:string[]}>('/api/flow-drafts',{method:'POST',body:JSON.stringify(graph)});if(response.status===201){setNotice('Draft revision saved. Nothing enrolled or sent.');await reload();}else setErrors(response.data.errors??['Draft could not be saved.']);}
    catch{setErrors(['Saving could not be confirmed. Reload saved revisions before retrying.']);}finally{setBusy(false);}};
  if(error)return <LoadState error={error}/>;
  if(!hasPermission(operator.role,'flow.read'))return <LoadState error="Your role cannot read flows."/>;
  return <div className="page-flow flow-page"><header className="page-head"><div><h1>Flows</h1><p role={notice?undefined:'status'}>{write?'Build a draft here. Saving never sends. A delegated manager can activate an eligible welcome or customer flow.':'Read saved drafts. Your role cannot change them.'}</p></div></header>
    {operator.role==='owner'?<><WelcomePanel/><CustomerReasonsPanel/></>:null}
    <FlowStarterLibraryPanel canEdit={write} busy={busy} onLoad={draft=>{
      loadDraft(draft,'Starter loaded. Edit it and save a draft revision.');
      flowName.current?.focus();
    }}/>
    <section className="panel"><h2>Draft revisions</h2><label>Saved revision<select value="" disabled={busy} onChange={e=>{const r=data?.revisions.find(r=>r.id===e.target.value);if(r)loadDraft(r.graph,'Saved draft loaded.');}}><option value="">Choose a saved draft</option>{data?.revisions.map(r=><option key={r.id} value={r.id}>{r.name} · {r.id.slice(0,8)}</option>)}</select></label></section>
    <section className="panel flow-editor"><h2>Flow canvas</h2>
    <label>Flow name<input ref={flowName} value={graph.name} readOnly={!write} onChange={e=>setGraph({...graph,name:e.target.value})}/></label>
    <label>Trigger event<input value={graph.trigger} readOnly={!write} onChange={e=>setGraph({...graph,trigger:e.target.value})}/></label>
    <label>Goal event<select value={graph.goalEvent ?? ''} disabled={!write} onChange={e=>setGraph({...graph,goalEvent:e.target.value==='order'?'order':undefined})}>
      <option value="">No goal</option><option value="order">Order placed</option>
    </select></label>
    <label>Relevance window (days)<input type="number" min={1} max={flowDraftLimits.relevanceDays} value={graph.relevanceDays ?? ''} readOnly={!write}
      onChange={e=>setGraph({...graph,relevanceDays:e.target.value ? e.target.valueAsNumber : undefined})}/></label>
    <div className="flow-toolbar"><label>Node kind<select value={kind} disabled={!write} onChange={e=>setKind(e.target.value as NodeKind)}>{Object.entries(nodeKinds).filter(([key])=>key!=='trigger'&&key!=='unavailable').map(([key,[title]])=><option key={key} value={key}>{title}</option>)}</select></label><button type="button" className="secondary-action" disabled={!write} onClick={()=>{const id=crypto.randomUUID();setGraph({...graph,nodes:[...graph.nodes,{id,kind,label:nodeKinds[kind][0],next:[]}]});setSelected(id);}}>Add node</button><button type="button" className="secondary-action" onClick={()=>setZoom(Math.max(.5,zoom-.25))}>Zoom out</button><button type="button" className="secondary-action" onClick={()=>setZoom(Math.min(2,zoom+.25))}>Zoom in</button><span>{Math.round(zoom*100)}%</span></div>
    <p>{nodeKinds[kind][1]} Every node is draft only.</p>
    <div className="flow-canvas" ref={canvas} tabIndex={0} role="region" aria-label="Flow canvas" onKeyDown={e=>{const move={ArrowLeft:[-80,0],ArrowRight:[80,0],ArrowUp:[0,-80],ArrowDown:[0,80]}[e.key];if(e.target===e.currentTarget&&move){e.preventDefault();e.currentTarget.scrollBy(move[0],move[1]);}}} onPointerDown={e=>{if(e.target!==e.currentTarget)return;drag.current={x:e.clientX,y:e.clientY,left:e.currentTarget.scrollLeft,top:e.currentTarget.scrollTop};e.currentTarget.setPointerCapture(e.pointerId);}} onPointerMove={e=>{if(drag.current){e.currentTarget.scrollLeft=drag.current.left+drag.current.x-e.clientX;e.currentTarget.scrollTop=drag.current.top+drag.current.y-e.clientY;}}} onPointerUp={()=>{drag.current=undefined;}} onPointerCancel={()=>{drag.current=undefined;}}>
      <ol className="flow-nodes" style={{zoom}}>{graph.nodes.map(n=><li key={n.id}><button type="button" className="secondary-action" aria-pressed={selected===n.id} onFocus={event=>event.currentTarget.scrollIntoView({block:'nearest',inline:'nearest'})} onClick={event=>{const button=event.currentTarget;setSelected(n.id);requestAnimationFrame(()=>button.scrollIntoView({block:'nearest',inline:'nearest'}));}}>{n.label}</button><p>{nodeKinds[n.kind][1]}</p><p>Next: {n.next.map(id=>graph.nodes.find(n=>n.id===id)?.label??'Missing node').join(', ')||'No connection'}</p></li>)}</ol>
    </div>
    {node?<fieldset><legend>Node details</legend><p>{nodeKinds[node.kind][1]}</p><label>Node name<input value={node.label} readOnly={!write} onChange={e=>patch({label:e.target.value})}/></label>
    {node.kind==='delay'?<label>Wait (hours)<input type="number" min={1} max={flowDraftLimits.delayHours} value={node.delayHours ?? ''} readOnly={!write}
      onChange={e=>patch({delayHours:e.target.value ? e.target.valueAsNumber : undefined})}/></label>:null}
    {node.kind==='email'?<fieldset><legend>Email message</legend>{write?<FlowTemplatePicker value={node.email?.templateId??''} busy={busy} onSelect={async id=>{const selectedId=node.id;if(!id)return;setBusy(true);try{const result=await requestJson<{email:NonNullable<typeof node.email>}>('/api/flow-drafts/templates/'+encodeURIComponent(id));if(result.status===200)setGraph(current=>({...current,nodes:current.nodes.map(n=>n.id===selectedId?{...n,email:result.data.email}:n)}));else setErrors(['Template could not be loaded.']);}catch{setErrors(['Template could not be loaded.']);}finally{setBusy(false);}}}/>:null}{email ? <>
      {email.templateId ? <p>This draft keeps its own copy. Later library edits leave this message unchanged.</p> : null}
      <label>Email subject<input value={email.subject} readOnly={!write}
        onChange={e => patch({email: {...email, subject: e.target.value}})}/></label>
      <label>Email preheader<input value={email.preheader} maxLength={flowDraftLimits.preheader} readOnly={!write}
        onChange={e => patch({email: {...email, preheader: e.target.value}})}/></label>
      <label>Email HTML<textarea value={email.html} readOnly={!write}
        onChange={e => patch({email: {...email, html: e.target.value}})}/></label>
      <label>Plain text<textarea value={email.text} readOnly={!write}
        onChange={e => patch({email: {...email, text: e.target.value}})}/></label>
    </> : null}</fieldset>:null}{node.kind!=='exit'?<fieldset><legend>Continue to</legend>{graph.nodes.map(target=><label className="flow-connection" key={target.id}><input type="checkbox" disabled={!write} checked={node.next.includes(target.id)} onChange={e=>patch({next:e.target.checked?[...node.next,target.id]:node.next.filter(id=>id!==target.id)})}/>{target.label}</label>)}</fieldset>:null}{node.kind!=='trigger'?<button className="secondary-action" type="button" disabled={!write} onClick={()=>{setGraph({...graph,nodes:graph.nodes.filter(n=>n.id!==selected).map(n=>({...n,next:n.next.filter(id=>id!==selected)}))});setSelected('trigger');}}>Remove node</button>:null}</fieldset>:null}
    {errors.length?<div role="alert"><h3>Fix this draft</h3><ul>{errors.map(error=><li key={error}>{error}</li>)}</ul></div>:null}{notice?<p role="status">{notice}</p>:null}<button className="primary-action" type="button" disabled={!write||busy} onClick={()=>void save()}>Save draft revision</button></section></div>;
}
