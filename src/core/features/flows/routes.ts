import {Hono} from 'hono';
import type {AuthVariables} from '@/core/features/auth/routes';
import type {Platform} from '@/core/shared/platform';
import {saveFlowDraft} from './drafts';
import {starterComposition,starterTemplates} from '../campaigns/starter-templates';
import {loadBrandKit} from '../settings/brand-kit-store';
import {welcomeSettingsRoutes} from './welcome-settings';
import {customerReasonRoutes} from './customer-reasons';
import {readFlowStarterLibrary} from './starter-library';
/** Saving a graph never enrolls a subscriber. */
export function flowDraftRoutes(platform:Platform) {
  const db=platform.database.$client, routes=new Hono<{Variables:AuthVariables}>();
  routes.get('/flow-drafts/starters', async c => c.json(await readFlowStarterLibrary(db)));
  routes.get('/flow-drafts/templates',async c=>c.json({templates:[...starterTemplates.map(({id,name})=>({id,name})),...(await db.prepare('SELECT id,name FROM campaign_templates ORDER BY updated_at DESC LIMIT 100').all()).results]}));
  routes.get('/flow-drafts/templates/:id',async c=>{
    const id=c.req.param('id'),starter=starterTemplates.find(item=>item.id===id);
    const row=starter?null:await db.prepare('SELECT composition_json FROM campaign_templates WHERE id=?').bind(id).first<{composition_json:string}>();
    if(!starter&&!row)return c.json({error:'template_not_found'},404);
    const composition=starter?starterComposition(starter,(await loadBrandKit(db)).kit):JSON.parse(row!.composition_json).composition;
    return c.json({email:{templateId:id,subject:composition.emailSubject??'',preheader:composition.preheader??'',html:composition.emailBody??'',text:composition.emailText??''}});
  });
  routes.get('/flow-drafts',async c=>c.json({revisions:(await db.prepare('SELECT * FROM flow_draft_revisions ORDER BY created_at DESC,id DESC LIMIT 100').all()).results.map(row=>({...row,graph:JSON.parse(String(row.graph_json))}))}));
  routes.post('/flow-drafts',async c=>{
    const result=await saveFlowDraft(db,await c.req.json().catch(()=>null),{id:c.get('operator').id});
    if ('error' in result) return c.json(result,result.error==='flow_validation'?422:400);
    const {id,revisionId,state}=result;
    return c.json({id,revisionId,state},201);
  });
  routes.route('/',welcomeSettingsRoutes(platform));
  routes.route('/',customerReasonRoutes(platform));
  return routes;
}
