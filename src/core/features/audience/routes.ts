import {propertyDefinitions} from './properties/read';
import { audiencePropertyColumns } from './properties/columns';
import {validatePropertyFields,editContactProperties} from './properties/write';
import {PropertyError} from './properties/types';
import {programme} from '@/core/features/sms/policy';
import {manualEntrySchema as consentCapture} from './manual-entry-schema';
import {loadSignupDescription} from './signup-routes';
import {SenderAuthorityChanged, senderWriteAuthority} from '@/core/features/settings/sender-authority';
import {loadSenderSettings, sendingWait} from '@/core/features/settings/sender-persistence';
import {confirmationMail} from './confirmation-mail';
import {loadOptInMode} from './opt-in-modes';
import type { AuthVariables } from '@/core/features/auth/routes';
import type {Platform,AppBindings} from '@/core/shared/platform';
import {createContactErasure,ErasureAdmissionConflict,ErasureAmbiguousText} from './erasure/service';
import {audienceImportContext} from './import-service';
import { Hono } from 'hono';
import { z } from 'zod';

import { readParams } from '@/core/api/input';
import { readJson } from '@/core/api/input';

import type { createAudienceService } from './service';
import { welcomeReaderLimit } from './welcome-readers';
import { readContactTimeline } from './contact-timeline';
import { plainVersion } from '../move-in/incumbent-policy';
import { isIanaTimeZone } from '@/core/features/lifecycle/schedule';
import { recordActivity } from '@/core/features/auth/activity-record';
import { hasPermission } from '@/core/features/auth/permissions';
import { contactPrivacyRole } from '@/core/features/auth/response-privacy';

const contactParams = z.object({ id: z.string().min(1) });

const merge = z.object({ survivorContactId: z.string().min(1), mergedContactId: z.string().min(1) });

export function createAudienceRoutes(service: ReturnType<typeof createAudienceService>, database: D1Database, platform:Platform, environment:AppBindings) {
  const erasure=createContactErasure(database,platform.config.contactHashSalt,{ASSETS_BUCKET:environment.ASSETS_BUCKET});
  const routes = new Hono<{Variables:AuthVariables}>();

  routes.get('/audience', async context => {
    const contacts = await service.list();
    const unmasked = hasPermission(contactPrivacyRole(context.get('operator')), 'contact.unmasked');
    const columns = unmasked ? await audiencePropertyColumns(database, contacts.map(contact => contact.id)) : {};
    return context.json({ contacts, ...columns });
  });
  routes.get('/contacts/consent', async context => {
    const description = await loadSignupDescription(platform);
    const canEnterContact = hasPermission(contactPrivacyRole(context.get('operator')), 'contact.subscribe');
    return context.json({
      ...description,
      ...(canEnterContact ? {propertyColumns: (await audiencePropertyColumns(database)).propertyColumns} : {}),
      mode: await loadOptInMode(database, 'manual'),
      sms: description.sms
        ? {...description.sms, available: true, category: programme(platform).category}
        : {available: false, detail: platform.config.modules.sms.enabled ? 'SMS transport is unavailable.' : platform.config.modules.sms.detail},
    });
  });
  routes.get('/contacts/search', async context => {
    const query=z.object({address:z.string().trim().min(2).max(320)}).safeParse(context.req.query());
    if(!query.success)return context.json({error:'invalid_search'},400);
    // Matches on fragments would reveal destinations a masked role cannot read.
    const exact=!hasPermission(contactPrivacyRole(context.get('operator')),'contact.unmasked');
    return context.json({contacts:await service.search(query.data.address,exact)});
  });
  routes.post('/contacts/merge-preview',async context=>{
    const parsed=await readJson(context,merge);if('error'in parsed)return parsed.error;
    try {return context.json(await service.previewMerge(parsed.data.survivorContactId,parsed.data.mergedContactId));}
    catch(error) {return context.json({error:'contact_merge_failed',detail:error instanceof Error?error.message:'Unable to preview merge.'},409);}
  });
  const identifier = z.string().min(1).max(200).regex(/\S/).refine(value => !value.includes('\0'));
  const manager = z.object({ agent_id: identifier, client_id: identifier, consent: identifier }).strict();
  routes.put('/settings/welcome-readers', async context => {
    context.header('Cache-Control', 'private, no-store');
    const owner = context.get('operator');
    const installation = platform.agentInstallation;
    if (owner.role !== 'owner' || !installation) return context.json({ error: 'forbidden' }, 403);
    const selection = z.object({
      sender: z.string().min(1).max(200),
      readers: z.array(z.string().trim().toLowerCase().max(320).email()).min(1).max(welcomeReaderLimit)
        .refine(values => new Set(values).size === values.length),
    }).strict().nullable();
    const input = manager.extend({ selection }).safeParse(await context.req.json().catch(() => null));
    if (!input.success) return context.json({ error: 'invalid_request' }, 400);
    const { agent_id, client_id, consent } = input.data;
    const reader = { sponsor: owner.id, agent: agent_id, client: client_id, consent };
    try {
      const session = await senderWriteAuthority(platform, context.req.raw, owner.id);
      const result = await service.welcomeEvidence.delegate(installation, reader, session, input.data.selection);
      return result ? context.json(result) : context.json({ error: 'unavailable' }, 404);
    } catch (error) {
      if (error instanceof SenderAuthorityChanged) return context.json({ error: 'unauthenticated' }, 401);
      throw error;
    }
  });
  for (const kind of ['preference', 'confirmation'] as const) routes.get(`/contacts/:id/${kind}-reference/:evidence`, async context => {
    const owner = context.get('operator');
    const installation = platform.agentInstallation;
    if (owner.role !== 'owner' || !installation) return context.json({ error: 'forbidden' }, 403);
    const id = z.string().regex(/^[A-Za-z0-9_:-]{1,200}$/);
    const parsed = readParams(context, z.object({ id, evidence: id }));
    if ('error' in parsed) return parsed.error;
    const agent = manager.safeParse(context.req.query());
    if (!agent.success) return context.json({ error: 'invalid_agent' }, 400);
    const reader = { sponsor: owner.id, agent: agent.data.agent_id, client: agent.data.client_id, consent: agent.data.consent };
    const session = await senderWriteAuthority(platform, context.req.raw, owner.id).catch(error => {
      if (error instanceof SenderAuthorityChanged) return null;
      throw error;
    });
    if (!session) return context.json({ error: 'unauthenticated' }, 401);
    const evidence = service[`${kind}Evidence`];
    const pair = await evidence.issue(installation, reader, parsed.data.id, parsed.data.evidence, session);
    context.header('Cache-Control', 'private, no-store');
    return pair ? context.json(pair) : context.json({ error: 'unavailable' }, 404);
  });
  routes.get('/contacts/:id' , async (context) => {
    const parsed = readParams(context, contactParams);
    if ('error' in parsed) return parsed.error;

    const detail = await service.detail(parsed.data.id);
    if (!detail) return context.json({ error: 'not_found' }, 404);
    const metadata = (await database.prepare(`SELECT m.id,m.capture_ip,m.confirmation_ip,
        a.operator_role, a.wording_json, a.answers_json FROM consent_capture_metadata m
      LEFT JOIN incumbent_consent_links l ON l.id=m.id AND l.contact_id=m.contact_id
      LEFT JOIN consent_attestations a ON a.id=l.attestation_id AND a.wording_version=? AND ? IN ('owner','admin')
      WHERE m.contact_id=?`).bind(plainVersion,context.get('operator').role,parsed.data.id)
      .all<{id:string;capture_ip:string|null;confirmation_ip:string|null;operator_role:string|null;wording_json:string|null;answers_json:string|null}>()).results;
    const importObservations=(await database.prepare('SELECT * FROM audience_import_observations WHERE contact_id=? ORDER BY created_at').bind(parsed.data.id).all()).results;
    const campaignHistory=(await database.prepare(`WITH RECURSIVE identities(id) AS (SELECT ? UNION SELECT m.merged_contact_id FROM contact_merges m JOIN identities i ON m.survivor_contact_id=i.id) SELECT r.id,r.campaign_id AS campaignId,v.name,r.channel,r.transport_disposition AS disposition,r.skip_reason AS skipReason,r.created_at AS createdAt FROM recipient_steps r JOIN campaign_revisions v ON v.id=r.revision_id WHERE r.contact_id IN (SELECT id FROM identities) ORDER BY r.created_at DESC`).bind(parsed.data.id).all()).results;
    const smsServices=(await database.prepare('SELECT id,purpose,state,reason,provider_message_id,created_at,updated_at FROM sms_service_messages WHERE contact_id=? ORDER BY created_at DESC LIMIT 100').bind(parsed.data.id).all()).results;
    const timeline=await readContactTimeline(database,parsed.data.id,detail);
    const profile=await (await import('./contact-profile')).readContactProfile(platform,parsed.data.id);
    const change=await service.addressChanges.latest(parsed.data.id);
    const addressChange=change?.state==='owner'?{id:change.id,from:change.from_email,to:change.to_email,reason:change.reason,requestedAt:change.requested_at,
      ...(await service.addressChanges.confirmed(change.to_email)?{}:await confirmationMail(platform).then(mail=>mail.byForm||mail.ask_owner)?{signUpFirst:`${platform.config.publicBaseUrl.origin}/subscribe`}:{})}:null;
    const consent = detail.consent.map(evidence => {
      const row = metadata.find(item => item.id === evidence.id);
      return { ...evidence, captureIp: row?.capture_ip ?? null, confirmationIp: row?.confirmation_ip ?? null,
        ...(row?.wording_json && row.answers_json ? { ownerStatement: {
          role: row.operator_role, statements: JSON.parse(row.wording_json).statements, answers: JSON.parse(row.answers_json),
        } } : {}) };
    });
    return context.json({...detail,profile,addressChange,timeline,campaignHistory,importObservations,smsServices,consent});
  });
  routes.get('/audience/sms-services',async context=>context.json({messages:(await database.prepare('SELECT id,contact_id,purpose,state,reason,provider_message_id,expires_at,next_at,created_at,updated_at FROM sms_service_messages ORDER BY created_at DESC LIMIT 100').all()).results}));
  routes.post('/contacts/consent', async (context) => {
    const parsed = await readJson(context, consentCapture);
    if ('error' in parsed) return parsed.error;
    try {
      if(parsed.data.properties)validatePropertyFields(await propertyDefinitions(database),parsed.data.properties);
      const operator=context.get('operator'),mode=await loadOptInMode(database,'manual');
      const authority=await senderWriteAuthority(platform,context.req.raw,operator.id);
      const input={...parsed.data,captureMethod:'operator-recorded',captureSource:`Operator:${operator.displayName || operator.email} (${operator.id})|${parsed.data.permissionMethod ?? parsed.data.captureMethod}|${parsed.data.channel==='sms'?'express-written|':''}${parsed.data.captureSource}`};
      let result;
      if(input.channel==='email'){
        const wait=mode.mode==='double'?await sendingWait(platform):undefined;
        if(wait)return context.json({error:'manual_entry_confirmation_unavailable',detail:`Hand entry asks each person to confirm by email, and Mango cannot send email yet. ${wait} Meanwhile an Owner or Admin can set hand entry to single opt-in under Settings → Opt-in, or you can import your list with its original consent evidence. Nothing was saved.`},409);
        if(!input.contact.email||!await service.canCaptureManualEmail(input.contact.email))return context.json({error:'manual_entry_existing_restriction',detail:'This address is already subscribed, unsubscribed or suppressed. Hand entry cannot change that state.'},409);
        await service.ensureContact(input.contact,new Date());
        result=await service.capturePublicSignup({...input,confirmationRequired:mode.mode==='double',optInPolicy:{mode,allowResubscribe:false,operator:authority}});
        if(!result)return context.json({error:'manual_entry_state_changed',detail:'The address or opt-in mode changed. Review it before trying again.'},409);
      }else result=await service.captureConsent({...input,confirmationRequired:true,optInPolicy:{operator:authority,allowResubscribe:false}});
      if(parsed.data.properties)await editContactProperties(database,result.contact.id,parsed.data.properties,{kind:'operator',label:operator.displayName||operator.email,reference:operator.id});
      await recordActivity(database, {key: `consent-entered:${result.evidence.id}`, action: 'consent.entered', entityType: 'contact', entityId: result.contact.id, actorId: context.get('operator').id,
        detail: {channel: parsed.data.channel, captureMethod: input.captureMethod, captureSource: input.captureSource, messageCategory: parsed.data.messageCategory}});
      return context.json({ contact: result.contact, evidence: result.evidence, confirmationRequired: Boolean(result.confirmation) }, 201);
    } catch (error) {
      if(error instanceof PropertyError)return context.json({error:error.code,property:error.key},error.status);
      return context.json({ error: 'consent_capture_failed', detail: error instanceof Error ? error.message : 'Consent capture failed.' }, 409);
    }
  });
  routes.patch('/contacts/:id/email-time-zone', async context => {
    const params = readParams(context, contactParams);
    if ('error' in params) return params.error;
    const parsed = await readJson(context, z.object({
      evidence: z.object({
        timeZone: z.string().trim().min(1).max(100).refine(isIanaTimeZone, 'Choose a valid IANA time zone.'),
        source: z.string().trim().min(1).max(200),
        recordedAt: z.string().datetime().refine(value => {
          const recordedAt = Date.parse(value);
          return recordedAt >= 0 && recordedAt <= Date.now();
        }, 'Choose an evidence date between 1970 and now.'),
      }).strict().nullable(),
    }).strict());
    if ('error' in parsed) return parsed.error;
    const {evidence} = parsed.data;
    const result = await database.prepare(`UPDATE contacts SET email_time_zone=?,email_time_zone_source=?,
      email_time_zone_recorded_at=?,updated_at=? WHERE id=? AND merge_lock IS NULL`)
      .bind(evidence?.timeZone ?? null, evidence?.source ?? null, evidence ? Date.parse(evidence.recordedAt) : null,
        Date.now(), params.data.id).run();
    if (!result.meta.changes) return context.json({error:'contact_unavailable'},404);
    return context.json({evidence});
  });
  routes.post('/contacts/merge', async (context) => {
    const parsed = await readJson(context, merge);
    if ('error' in parsed) return parsed.error;
    try {
      const contact = await service.mergeContacts(parsed.data.survivorContactId, parsed.data.mergedContactId, context.get('operator').id);
      return context.json({ contact });
    } catch (error) {
      return context.json({ error: 'contact_merge_failed', detail: error instanceof Error ? error.message : 'Contact merge failed.' }, 409);
    }
  });
  routes.post('/contacts/address-changes/:id', async context => {
    const parsed = await readJson(context, z.object({ allow: z.boolean() }).strict());
    if ('error' in parsed) return parsed.error;
    const [mail, description, sender] = await Promise.all([confirmationMail(platform), loadSignupDescription(platform), loadSenderSettings(platform)]);
    try {
      const decided = await service.addressChanges.decide(context.req.param('id'), parsed.data.allow, context.get('operator').id,
        { sender: sender.displayName, frequencyDisclosure: description.frequencyDisclosure }, !mail.byForm && !mail.ask_owner);
      return decided ? context.json(decided) : context.json({ error: 'address_change_closed', detail: 'This request was already decided or replaced. Reload the page.' }, 409);
    } catch (error) {
      return context.json({ error: 'address_change_failed', detail: error instanceof Error ? error.message : 'The address could not be changed.' }, 409);
    }
  });
  routes.delete('/contacts/:id', async (context) => {
    const parsed = readParams(context, contactParams);
    if ('error' in parsed) return parsed.error;
    const authority=await audienceImportContext(platform,context.get('operator').id,context.req.raw);
    let result;
    try{result=await erasure.begin(parsed.data.id,authority);}
    catch(error){
      if(error instanceof ErasureAdmissionConflict)return context.json({error:'contact_erasure_conflict',detail:error.message},409);
      if(error instanceof ErasureAmbiguousText)return context.json({error:'contact_erasure_ambiguous_text',store:error.store,detail:error.message},409);
      throw error;
    }
    if(!result)return context.json({error:'not_found'},404);
    if(!platform.config.local)await platform.jobs.enqueue({kind:'contact.erase',idempotencyKey:`erasure:${result.reference}`,payload:{reference:result.reference}});
    return context.json({kind:result.state==='complete'?'erased':'erasing',receipt:result},result.state==='complete'?200:202);
  });

  routes.get('/audience/erasures/:reference',async context=>{const result=await erasure.read(context.req.param('reference'));return result?context.json({receipt:result}):context.json({error:'not_found'},404);});
  routes.post('/audience/erasures/:reference/resume',async context=>{
    const result=await erasure.advance(context.req.param('reference'),await audienceImportContext(platform,context.get('operator').id,context.req.raw));
    return result?context.json({kind:result.state==='complete'?'erased':'erasing',receipt:result},result.state==='complete'?200:202):context.json({error:'not_found'},404);
  });
  return routes;
}
