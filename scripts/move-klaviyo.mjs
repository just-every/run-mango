import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { readPrivateFile } from '@runeditrun/rer/private-files';
import { csvRows, parseCsv } from '../src/core/features/audience/csv.ts';

function referenceReceipt(file, rows) {
  return rows.flatMap((row,index)=>Object.entries(row)
    .filter(([,value])=>/^https?:\/\/[^\s]+$/i.test(value.trim()))
    .map(([column])=>({file:file.name,row:index+2,column,outcome:'not-carried',
      reason:'The CSV contains a URL as a profile value. The linked content is outside the export and was not fetched.'})));
}

function campaignReceipt(file) {
  if (!file) return [];
  const columns=csvRows(file.csv)[0]?.map(name=>name.trim().toLowerCase())??[];
  if (!['campaign id','campaign message id','send channel'].every(name=>columns.includes(name))) {
    throw new Error('Use the current Klaviyo Campaigns → Export analytics CSV.');
  }
  return parseCsv(file.csv, {allowHeaderOnly:true,keepEmptyRecords:true}).map((row, index) => ({
    file:file.name, row:index+2,
    ...(/^[a-z\d_-]{1,80}$/i.test(row['campaign id'] ?? '') ? {sourceId:row['campaign id']} : {}),
    ...(/^[a-z\d_-]{1,80}$/i.test(row['campaign message id'] ?? '') ? {sourceMessageId:row['campaign message id']} : {}),
    outcome:'not-carried',
    reason:row.__parse_error ? 'Malformed analytics row.' :
      !row['campaign id'] || !row['campaign message id'] ? 'Missing campaign or message ID in the analytics export.' :
      'Klaviyo aggregate analytics have no Mango delivery ledger or campaign body to restore.',
  }));
}

export async function moveKlaviyo({origin, cookie, profiles, suppressions, campaigns, evidence, apply=false}) {
  const url=new URL(origin);
  if (url.href!==url.origin+'/' || (url.protocol!=='https:' && !(url.protocol==='http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) {
    throw new Error('Use a Mango HTTPS origin or a local loopback HTTP origin.');
  }
  if (typeof cookie!=='string' || !cookie.trim() || /[^\x20-\x7e]/.test(cookie)) throw new Error('Supply a native Mango session cookie in the private connection file.');
  const signal=AbortSignal.timeout(300_000);
  const request=async (path, body)=>{
    const response=await fetch(url.origin+'/api/audience/'+path,{
      method:'POST', headers:{Cookie:cookie,Origin:url.origin,Accept:'application/json','Content-Type':'application/json'},
      body:JSON.stringify(body),signal,redirect:'error',
    }).catch(() => { throw new Error(`Mango request failed at ${path}. Check the connection before retrying.`); });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  };
  const profileRows=parseCsv(profiles.csv,{allowHeaderOnly:true,keepEmptyRecords:true,sourceColumns:true});
  const suppressionRows=parseCsv(suppressions.csv,{allowHeaderOnly:true,keepEmptyRecords:true,sourceColumns:true});
  const reports=campaignReceipt(campaigns), references=referenceReceipt(profiles,profileRows);
  const started=performance.now();
  const preview=await request('import-preview',{
    files:[{...profiles,preset:'klaviyo-profiles'},{...suppressions,preset:'klaviyo-suppressions'}],
    consent:evidence.consent,attestations:evidence.attestations,
  });
  const previewMs=Math.round(performance.now()-started);
  const blocked = apply && preview.rows.some(row=>row.file===suppressions.name && row.outcome==='rejected');
  const blockedReason = 'Resolve the rejected global suppressions before applying.';
  const carried=new Set(['created','updated','combined-suppression']);
  const summary=(file, rows)=>{
    const count=blocked ? 0 : rows.filter(row=>carried.has(row.outcome)).length;
    return {file,in:rows.length,carried:count,reportedNotCarried:rows.length-count};
  };
  const counts=[
    ...[profiles,suppressions].map(file=>summary(file.name,preview.rows.filter(row=>row.file===file.name))),
    ...(campaigns?[summary(campaigns.name,reports)]:[]),
  ];
  if (counts[0].in!==profileRows.length || counts[1].in!==suppressionRows.length) {
    throw new Error('The reviewed counts differ from the source CSV row counts. The import was not started.');
  }
  const exceptions=preview.rows.flatMap(({file,row,outcome,reason,warnings}) => {
    if (blocked && carried.has(outcome)) return [{file,row,outcome:'not-carried',reasons:[blockedReason,...warnings]}];
    const reasons=[...(reason?[reason]:[]),...warnings.filter(warning=>outcome!=='combined-suppression'||!warning.startsWith('Applied to the matching'))];
    return !carried.has(outcome)||reasons.length ? [{file,row,outcome,reasons}] : [];
  });
  const receipt={counts,references:{in:references.length,carried:0,reportedNotCarried:references.length},
    exceptions:[...exceptions,...reports,...references],previewMs,attestations:preview.attestationSources};
  if(!apply) return {...receipt,mode:'preview'};
  if (blocked) return {...receipt,mode:'blocked',reason:blockedReason};
  const applyStarted=performance.now();
  let {job}=await request('imports',{fingerprint:preview.fingerprint});
  const continuation='imports/'+encodeURIComponent(job.id)+'/resume';
  let continuations=0;
  while(job.state==='applying'||job.state==='queued'){
    const checkpoint=job.checkpoint;
    ({job}=await request(continuation,{}));
    continuations++;
    if (job.state==='applying' && job.checkpoint===checkpoint) throw new Error(`Import ${job.id} made no progress. Check its job journal before resuming.`);
  }
  if(job.state!=='completed') throw new Error(`Import ${job.id} is ${job.state}. Check its job journal before resuming.`);
  return {...receipt,mode:'completed',jobId:job.id,reportPath:'/api/audience/imports/'+job.id+'/report',continuations,
    applyMs:Math.round(performance.now()-applyStarted)};
}

if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const {values}=parseArgs({options:{connection:{type:'string'},profiles:{type:'string'},suppressions:{type:'string'},campaigns:{type:'string'},evidence:{type:'string'},apply:{type:'boolean'}}});
    if(!values.connection||!values.profiles||!values.suppressions||!values.evidence) {
      throw new Error('Usage: node scripts/move-klaviyo.mjs --connection SESSION.json --profiles PROFILES.csv --suppressions SUPPRESSIONS.csv --evidence CONSENT.json [--campaigns ANALYTICS.csv] [--apply]');
    }
    const csv=async path=>({name:basename(path),csv:await readFile(path,'utf8')});
    const [connection,profiles,suppressions,evidence,campaigns]=await Promise.all([
      readPrivateFile(values.connection).then(JSON.parse), csv(values.profiles), csv(values.suppressions),
      readPrivateFile(values.evidence).then(JSON.parse), values.campaigns?csv(values.campaigns):undefined,
    ]);
    const receipt=await moveKlaviyo({origin:connection.origin,cookie:connection.cookie,profiles,suppressions,evidence,campaigns,apply:values.apply});
    console.log(JSON.stringify(receipt,null,2));
    if(receipt.mode==='blocked')process.exitCode=1;
  } catch (error) {
    console.error(error instanceof SyntaxError ? 'A JSON input could not be read.' : error.message);
    process.exitCode=1;
  }
}
