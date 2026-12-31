import {propertyDefinitions} from './properties/read';
import {readSourceExport} from '../move-in/source-api';
import {sourceExtrasSchema} from '../move-in/source-extras';
import {sourcePresets} from '../move-in/csv-sources';
import {klaviyoListPreset} from '../move-in/klaviyo-list';
import {isMailchimpPreset,mailchimpLabels} from '../move-in/mailchimp-contacts';
import {kitPreset} from '../move-in/kit-contacts';
import {attestationsSchema,wordingVersion} from '../move-in/incumbent-policy';
import {withLastAnswers} from '../move-in/last-answers';
import {readSignupRefusals} from './signup-refusals';
import { loadSignupSettings, saveSignupSettings, signupEmbed, signupSettingsSchema } from './signup-settings';
import { SenderAuthorityChanged } from '@/core/features/settings/sender-authority';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AuthVariables } from '@/core/features/auth/routes';
import type { Platform } from '@/core/shared/platform';
import { createAudienceImportService, audienceImportContext } from './import-service';
import { defaultMapping, presetStatuses } from './import-types';
import { loadSignupDescription } from './signup-routes';
import { activeSignupGuide } from './signup-guides';
import { relaySubscribeSiteKey } from './signup-security';
import { AudienceCsvUnavailable } from './import-opt-out-lines';
import { importConflict } from './import-conflict';
import { recordActivity } from '@/core/features/auth/activity-record';
import { peopleListed } from './listed-elsewhere';
import { signupPage } from './confirmation-mail';
const inputSchema=z.object({files:z.array(z.object({name:z.string().min(1).max(200),csv:z.string().min(1),preset:z.enum(Object.keys(presetStatuses)),mapping:z.record(z.string(),z.string()).optional()})).min(1).max(10),consent:z.record(z.string(),z.string()).optional(),attestations:attestationsSchema.optional(),sourceExtras:sourceExtrasSchema.optional()});
export function createAudienceImportRoutes(platform: Platform) {
  const routes=new Hono<{Variables:AuthVariables}>(); const service=createAudienceImportService(platform);
  routes.post('/audience/import-source',async context=>{
    const input=z.object({provider:z.enum(['activecampaign','klaviyo']),endpoint:z.string().url().max(300),key:z.string().trim().min(1).max(512)}).strict().safeParse(await context.req.json().catch(()=>null));
    if(!input.success)return context.json({error:'invalid_source_export'},400);
    try{const result=await readSourceExport(input.data.provider,input.data.endpoint,input.data.key);sourceExtrasSchema.parse(result.sourceExtras);return context.json(result);}
    catch{return context.json({error:'source_export_refused',detail:'The endpoint, credential or export could not be verified. Nothing was imported.'},422);}
  });
  // Named to signed-in staff who may import, never to an agent.
  routes.get('/audience/import-left',async context=>{
    const [listed,signup]=await Promise.all([peopleListed(platform),signupPage(platform)]);
    return context.json({...listed,signup});
  });
  routes.get('/audience/import-presets',async context=>{
    const categories=await platform.database.$client.prepare(`SELECT 'newsletter' AS category
      UNION SELECT message_category FROM campaign_revisions WHERE TRIM(message_category) <> ''
      UNION SELECT message_category FROM consent_evidence WHERE TRIM(message_category) <> ''
      UNION SELECT TRIM(json_extract(scope_json,'$.messageCategory')) FROM consent_attestations WHERE TRIM(json_extract(scope_json,'$.messageCategory')) <> ''
      ORDER BY category`).all<{category:string}>();
    return context.json({messageCategories:categories.results.map(row=>row.category),presets:Object.entries(presetStatuses).map(([id,status])=>{
      if (id === 'csv-subscribed') return {
        id, status, label: 'CSV: subscribed',
        description: 'Your own email list. You can attest to explicit, dated opt-ins with their original capture method and wording, or require a separate confirmation. A preset alone gives nobody permission.',
      };
      if (id === klaviyoListPreset) return {
        id, status, label: 'Klaviyo list or segment CSV',
        description: 'Include Email Marketing Consent, Email Marketing Consent Timestamp and Email Suppressions. Eligible subscribed rows require your source attestation.',
      };
      if (isMailchimpPreset(id)) return {
        id, status, label: mailchimpLabels[id],
        description: 'One file of Mailchimp\'s audience export. Tags, groups and audience fields stay on each contact. '
          + (id === 'mailchimp-subscribed' ? 'Subscribed people need your source attestation.' : 'Nobody in this file can be mailed.'),
      };
      if (id === kitPreset) return {
        id, status, label: 'Kit (ConvertKit) subscriber export',
        description: 'Any file of Kit\'s subscriber export. Its Status column decides who can be mailed; without that column nobody can. Tags and other columns stay on each contact. Confirmed people need your source attestation and the time you exported the file.',
      };
      return {id,status,label:id==='klaviyo'?'Klaviyo API export':sourcePresets[id]?`${sourcePresets[id]} CSV export`:id==='mango'?'Mango audience export':id.replace('csv-','CSV: '),description:sourcePresets[id]?'Original source statuses and attributes are retained. Active rows need your source attestation; every opt-out and suppression stays restricted.':id==='mango'?'Lossless Mango consent ledger':'Choose the status this CSV represents. Preview import then shows how its columns map, and you can change them. Restrictive row statuses always take precedence.'};
    }),
    // SMS columns are offered only where text messages are enabled.
    fields:Object.keys(defaultMapping).filter(id=>platform.sms||!id.startsWith('sms_')).map(id=>({id,label:id.replaceAll('_',' ')})).concat((await propertyDefinitions(platform.database.$client)).map(d=>({id:'property:'+d.key,label:`${d.label} (${d.type==='money'?'USD money':d.type})` })))});
  });
  routes.get('/audience/signup/refusals',async context=>{
    const [report, settings] = await Promise.all([readSignupRefusals(platform.database.$client), loadSignupSettings(platform)]);
    const challengeConfigured = Boolean(platform.config.signupTurnstile);
    return context.json({...report,challengeConfigured,popupVerificationUnavailable:
      settings.popupDismissDays != null && settings.popupChallengeEnabled && !challengeConfigured});
  });
  routes.get('/audience/signup',async context=>{
    const origin=platform.config.local===true?new URL(context.req.url).origin:platform.config.publicBaseUrl;
    const settings = await loadSignupSettings(platform);
    const description = await loadSignupDescription(platform, {includeGuide: true, settings});
    const guideUnavailable = Boolean(relaySubscribeSiteKey(platform));
    const guide = settings.kioskEnabled || guideUnavailable ? await activeSignupGuide(platform.database.$client) : description.guide;
    return context.json({
      ...description,
      guide,
      guideUnavailable,
      embedOrigins:settings.embedOrigins,
      ...signupEmbed(settings,origin),
      popupDismissDays:settings.popupDismissDays ?? null,
      popupChallengeEnabled:settings.popupChallengeEnabled,
      challengeConfigured:Boolean(platform.config.signupTurnstile),
    });
  });
  routes.put('/audience/signup',async context=>{
    context.header('Cache-Control','no-store');
    const operator=context.get('operator'); if(!operator)return context.json({error:'unauthenticated'},401);
    const parsed=signupSettingsSchema.safeParse(await context.req.json().catch(()=>null));
    if(!parsed.success)return context.json({error:'invalid_signup_settings',fields:parsed.error.flatten().fieldErrors},400);
    try {return context.json(await saveSignupSettings(platform,parsed.data,operator.id,context.req.raw));}
    catch(error){return context.json({error:error instanceof SenderAuthorityChanged?'challenge_change_owner_or_admin_required':error instanceof Error&&error.message==='kiosk_challenge_required'?'kiosk_challenge_required':'signup_settings_save_failed'},error instanceof SenderAuthorityChanged?403:error instanceof Error&&error.message==='kiosk_challenge_required'?400:500);}
  });
  routes.get('/audience/export',async context=>{
    context.header('Cache-Control','no-store');
    try {
      const csv=await service.exportCsv();
      await recordActivity(platform.database.$client,{key:`audience-exported:${crypto.randomUUID()}`,action:'audience.exported',entityType:'audience',entityId:'audience',actorId:context.get('operator').id});
      return new Response(csv,{headers:{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="audience.csv"','Cache-Control':'no-store'}});
    }
    catch(error) {
      if(error instanceof AudienceCsvUnavailable)return context.json({error:'complete_csv_unavailable',detail:error.message,help:'/docs/backup-and-export#export-and-restore-a-local-copy'},409);
      throw error;
    }
  });
  routes.post('/audience/import-preview',async context=>{
    const parsed=inputSchema.safeParse(await context.req.json().catch(()=>null));
    if(!parsed.success) return context.json({error:'invalid_import',detail:'Choose CSV files and their export presets.'},400);
    try{
      const operator=context.get('operator'),preview=await service.preview(parsed.data,await audienceImportContext(platform,operator.id,context.req.raw));
      return context.json({...preview,attestationSources:await withLastAnswers(platform.database.$client,preview.attestationSources,operator.id,key=>wordingVersion(key.slice(0,key.indexOf(':'))))});
    }
    catch(error){return context.json({error:'import_preview_failed',detail:error instanceof Error?error.message:'Preview failed.'},400);}
  });
  routes.post('/audience/imports',async context=>{
    const body=await context.req.json().catch(()=>null);
    if(typeof body?.fingerprint!=='string')return context.json({error:'review_required'},400);
    try{
      const job=await service.create(body.fingerprint,await audienceImportContext(platform,context.get('operator').id,context.req.raw),{operator:context.get('operator'),request:context.req.raw});
      await recordActivity(platform.database.$client,{key:`import-applied:${job.id}`,action:'import.applied',entityType:'audience-import',entityId:job.id,actorId:context.get('operator').id,detail:{state:job.state}});
      return context.json({job});
    }
    catch(error){return context.json({error:'import_conflict',...importConflict(error,'start')},409);}
  });
  routes.post('/audience/import-preview/:fingerprint/withdraw',async context=>{
    const withdrawn=await service.withdraw(context.req.param('fingerprint'),await audienceImportContext(platform,context.get('operator').id,context.req.raw));
    return withdrawn?context.json({withdrawn}):context.json({error:'import_started',detail:'This import has already started or was withdrawn, so there is nothing to withdraw. If it started, you can undo it under Imports.'},409);
  });
  routes.get('/audience/imports',async context=>{
    const authority=await audienceImportContext(platform,context.get('operator').id,context.req.raw);
    const jobs=await Promise.all((await service.jobs()).map(job=>service.read(job.id,authority)));
    const abandoned=await service.abandonments(jobs.map(job=>job.id));
    return context.json({jobs:jobs.map(job=>({...job,...abandoned.get(job.id)}))});
  });
  routes.get('/audience/imports/:id/report',async context=>{
    try{return new Response(await service.report(context.req.param('id'),await audienceImportContext(platform,context.get('operator').id,context.req.raw)),{headers:{'Content-Type':'text/markdown; charset=utf-8','Content-Disposition':'attachment; filename=import-reconciliation.md','Cache-Control':'no-store'}});}
    catch{return context.json({error:'report_unavailable'},409);}
  });
  routes.get('/audience/imports/:id',async context=>{
    try{return context.json({job:await service.read(context.req.param('id'),await audienceImportContext(platform,context.get('operator').id,context.req.raw))});}
    catch{return context.json({error:'not_found'},404);}
  });
  for(const action of ['resume','undo','abandon'] as const)routes.post(`/audience/imports/:id/${action}`,async context=>{
    try{const job=await service[action](context.req.param('id'),await audienceImportContext(platform,context.get('operator').id,context.req.raw));return context.json({job:{...job,...(await service.abandonments([job.id])).get(job.id)}});}
    catch(error){return context.json({error:'import_conflict',...importConflict(error,action)},409);}
  });
  return routes;
}
