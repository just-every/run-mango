import {campaignApprovalPolicy, campaignApprovalRestriction} from '@/core/features/auth/campaign-approval-policy';
import {CatalogUnavailable} from './catalog-blocks';
import {ReusableBlockError} from './reusable-block-model';
import {MobileEmailError} from './email-mobile';
import { CampaignExportLimitError } from './export';
import type { CampaignResults } from './result-model';
import { hasPermission } from '@/core/features/auth/permissions';
import { campaignReportCsvResponse } from '@/core/features/insights/campaign-recipient-csv';
import { EmailTooLargeError } from './email-size';
import { AnalyticsCampaignNameError } from '@/core/features/settings/analytics-policy';
import { createCampaignReuseRoutes } from './reuse-routes';
import type { createAuthoringService } from './authoring-service';
import { createDraftSchema } from './create-draft';
import { authoringAudienceSchema } from './authoring-audience';
import type { AuthVariables } from '@/core/features/auth/routes';
import { Hono } from 'hono';
import { z } from 'zod';

import { readJson, readParams } from '@/core/api/input';

import { UnsettledEmailBodyError } from './authoring-content';
import { campaignStates } from './result-model';
import { draftCompositionSchema, type DraftComposition } from './draft-composition';
import { discardDraft, draftDiscardConflict } from './discard-draft';
import type { createCampaignService } from './service';
import { isCalendarDate } from './calendar';
import { sponsorshipBookingSchema } from './sponsorships';

const identifier = z.object({ id: z.string().min(1) });
// Keep the editor's precondition out of the composition used by creation,
// measurement and other draft clients. An older editor cannot submit blindly.
const draftPatch = draftCompositionSchema.safeExtend({
  savedAt: z.number().int().nonnegative().optional(),
  replacePlainText: z.literal(true).optional(),
}).refine(({savedAt, replacePlainText, ...fields}) => Object.keys(fields).length > 0,
  {message: 'At least one draft composition field is required.'});
const calendarQuery = z.object({
  view: z.enum(['week', 'month']),
  date: z.string().refine(isCalendarDate).optional(),
});
const scheduleEdit = z.union([z.object({
  revisionId: z.string().min(1).max(200),
  stepId: z.string().min(1).max(200),
  localScheduledAt: z.string().length(16),
}).strict(), z.object({}).strict().transform(() => undefined)]);
/** The same refusal the composition schema gives, for the one rule that needs the saved setting. */
const invalidZone = (issues: ConstructorParameters<typeof z.ZodError>[0]) => ({ error: 'invalid_request', issues: z.treeifyError(new z.ZodError(issues)) });
/** A body that exceeds the settling limit is refused by name (CAMP-022). */
const settled = async <T,>(save: Promise<T>) => {
  try { return { saved: await save }; } catch (error) {
    if (error instanceof CatalogUnavailable) return {refused:{error:'catalog_unavailable',detail:error.message,fields:{emailBody:error.message}}};
    if (error instanceof ReusableBlockError) return {refused:{error:'reusable_block_conflict',detail:error.message,fields:{emailBody:error.message}}};
    if (error instanceof EmailTooLargeError) return {refused:{error:'email_too_large',detail:error.message,fields:{emailBody:error.message},size:error.size}};
    if (error instanceof AnalyticsCampaignNameError) {
      const detail = 'Remove @ and curly braces from the campaign name so Mango can tag web links.';
      return {refused: {error: error.message, detail, fields: {name: detail}}};
    }
    if (error instanceof MobileEmailError) return {refused:{error:"invalid_mobile_email",detail:error.message}};
    if (error instanceof UnsettledEmailBodyError) return { refused: { error: 'invalid_email_body', detail: error.message } };
    throw error;
  }
};

/** `mediaOrigin` is the deployment's own origin: campaign pages use it to recognise the draft's own images (CAMP-023). */
export function createCampaignRoutes(service: ReturnType<typeof createCampaignService>, authoring: ReturnType<typeof createAuthoringService>, mediaOrigin: string,
  db: D1Database, refreshChecks: (campaignId: string, revisionId: string) => Promise<{kind: string}>) {
  const routes = new Hono<{Variables:AuthVariables}>();
  // An explicitly blank address takes the configured value on save. Size the same footer.
  function withSenderAddress(draft: DraftComposition) {
    const address = authoring.sender().physicalAddress;
    return draft.physicalAddress !== undefined && !draft.physicalAddress.trim() && address
      ? {...draft, physicalAddress: address} : draft;
  }
  function subjectTestReport<T extends {campaign: unknown; results?: CampaignResults}>(detail: T, canReadReports: boolean) {
    if (canReadReports || !detail.results?.steps.some(step => step.subjectTestResult)) return detail;
    return {...detail, results: {...detail.results,
      steps: detail.results.steps.map(({subjectTestResult: _, ...step}) => step),
    }};
  }
  routes.route('/',createCampaignReuseRoutes(authoring.reuse));
  async function reviewForOperator(campaignId: string, operatorId: string) {
    const [review,policy] = await Promise.all([service.review(campaignId),campaignApprovalPolicy(db)]);
    if (!review) return;
    const approvalRestriction = policy.enabled && review.revision?.state==='draft'
      ? campaignApprovalRestriction(review.revision.lastEditorOperatorId, operatorId) : undefined;
    return {...review, mediaOrigin, secondPersonApproval:policy.enabled, approvalRestriction};
  }

  routes.get('/campaign-starters', async context => context.json(await authoring.starters()));
  routes.get('/campaign-authoring', async context => context.json({ timezone: await authoring.newsletterZone(), sender: authoring.sender() }));
  routes.get('/sponsorship-slots', async context => context.json({ slots: await service.sponsorshipSlots() }));
  routes.post('/sponsorship-slots', async context => {
    const body = await readJson(context, sponsorshipBookingSchema);
    if ('error' in body) return body.error;
    const outcome = await settled(service.bookSponsorship(body.data, context.get('operator').id));
    if ('refused' in outcome) return context.json(outcome.refused, 400);
    const result = outcome.saved;
    if (result.kind === 'written') return context.json(result.revision, 201);
    if (result.kind === 'not_found') return context.json({ error: 'not_found' }, 404);
    if (result.kind === 'sponsor_link_conflict') {
      return context.json({ error: result.kind, detail: 'Choose a sponsor link that is trackable in plain text and appears only in the sponsor block.' }, 409);
    }
    if (result.kind === 'sponsor_link_limit') {
      return context.json({ error: result.kind, detail: 'This draft has reached its link limit. Remove a link before booking a sponsor.' }, 409);
    }
    if (result.kind === 'slot_booked') {
      return context.json({ error: result.kind, detail: 'This issue already has a sponsor booked.' }, 409);
    }
    return context.json({ error: 'slot_unavailable', detail: 'This draft changed or is no longer available. Refresh the slots and try again.' }, 409);
  });
  routes.post('/campaign-authoring/audience', async context => {
    const body = await readJson(context, authoringAudienceSchema);
    if ('error' in body) return body.error;
    return context.json(await authoring.audience(body.data));
  });
  routes.post('/campaign-authoring/email-size',async context=>{
    const body=await readJson(context,draftCompositionSchema.extend({campaignId:z.string().min(1).max(200).optional()}));
    if('error' in body)return body.error;
    const draft = body.data.campaignId ? withSenderAddress(body.data) : body.data;
    const result=await settled(authoring.emailSize(draft,body.data.campaignId));
    return 'refused' in result?context.json(result.refused,400):result.saved?context.json(result.saved):context.json({error:'campaign_draft_unavailable'},404);
  });
  routes.post('/proposals/generate', async context => {
    const result = await authoring.generate(context.get('operator').id);
    return context.json(result, result.kind === 'proposed' ? 201 : 409);
  });
  routes.post('/proposals/:id/dismiss', async context => {
    const body=await readJson(context,z.object({reason:z.string().trim().min(1).max(4000)}).strict());
    if ('error' in body) return body.error;
    const dismissed=await authoring.dismiss(context.req.param('id'),context.get('operator').id,body.data.reason);
    return dismissed?context.json({kind:'dismissed'}):context.json({kind:'unavailable',detail:'Only a live proposed suggestion can be dismissed.'},409);
  });
  routes.post('/proposals/:id/adopt', async context => {
    const outcome = await settled(authoring.adopt(context.req.param('id'), context.get('operator').id));
    if ('refused' in outcome) return context.json(outcome.refused,400);
    const result = outcome.saved;
    return context.json(result, result.kind === 'not_found' ? 404 : result.kind === 'unavailable' ? 409 : 200);
  });
  routes.get('/decision-desk', async (context) => context.json(await service.decisionDesk()));
  routes.get('/proposals/:id', async (context) => {
    const parsed = readParams(context, identifier);
    if ('error' in parsed) return parsed.error;
    const detail = await service.proposalDetail(parsed.data.id);
    return detail ? context.json({ ...detail, mediaOrigin }) : context.json({ error: 'not_found' }, 404);
  });
  routes.post('/campaigns', async context => {
    const body = await readJson(context, createDraftSchema);
    if ('error' in body) return body.error;
    if (body.data.mode === 'store-signal') {
      const outcome = await settled(authoring.fromSignal(body.data.starterSourceId,context.get('operator').id));
      if ('refused' in outcome) return context.json(outcome.refused,400);
      const result = outcome.saved;
      return context.json(result,result.kind==='draft'?201:409);
    }
    const composition: DraftComposition = body.data.mode === 'blank' ? { name: 'Untitled campaign' } : body.data.composition;
    const zoneIssues = await authoring.fallbackZoneIssues(composition.steps);
    if (zoneIssues.length) return context.json(invalidZone(zoneIssues), 400);
    const created = await settled(authoring.create(composition, context.get('operator').id));
    return 'refused' in created ? context.json(created.refused, 400) : context.json(created.saved, 201);
  });
  routes.get('/campaigns', async context => {
    const parsed = z.object({state:z.enum(campaignStates).optional(),channel:z.enum(['email','sms']).optional()}).safeParse(context.req.query());
    if (!parsed.success) return context.json({error:'invalid_campaign_filters'},400);
    const [collection, late, scheduler] = await Promise.all([service.listCampaigns(parsed.data), service.lateLetters(), service.scheduler()]);
    if (parsed.data.channel === 'sms' && !collection.smsEnabled) return context.json({error:'sms_disabled'},400);
    return context.json({...collection, late, scheduler});
  });
  routes.get('/campaigns/export', async context => {
    if (!hasPermission(context.get('operator').role, 'audience.export')) return context.json({error:'role_forbidden'},403);
    try { return campaignReportCsvResponse(await service.exportCsv(context.get('operator').id), 'campaigns.csv'); }
    catch (error) {
      if (error instanceof CampaignExportLimitError) return context.json({error:'campaign_export_too_large',detail:error.message},422);
      throw error;
    }
  });
  routes.get('/campaigns/calendar', async context => {
    const query = calendarQuery.safeParse(context.req.query());
    if (!query.success) return context.json({error:'invalid_calendar_period'},400);
    return context.json(await service.calendar(query.data.view, query.data.date));
  });
  routes.get('/campaigns/:id', async (context) => {
    const parsed = readParams(context, identifier);
    if ('error' in parsed) return parsed.error;
    const detail = await service.campaignDetail(parsed.data.id);
    return detail ? context.json({ ...subjectTestReport(detail, hasPermission(context.get('operator').role, 'report.read')), mediaOrigin }) : context.json({ error: 'not_found' }, 404);
  });
  routes.post('/campaigns/:id/edit-schedule',async context=>{
    const params = readParams(context, identifier);
    if ('error' in params) return params.error;
    const raw = await context.req.text();
    let move: z.infer<typeof scheduleEdit>;
    if (raw.trim()) {
      let jsonBody: unknown;
      try { jsonBody = JSON.parse(raw); } catch { jsonBody = undefined; }
      const parsed = scheduleEdit.safeParse(jsonBody);
      if (!parsed.success) return context.json({ error: 'invalid_request', issues: z.treeifyError(parsed.error) }, 400);
      move = parsed.data;
    }
    const outcome=await settled(service.editSchedule(params.data.id,context.get('operator').id,move));
    if ('refused' in outcome) return context.json(outcome.refused,400);
    const result=outcome.saved;
    if (result?.kind === 'existing-draft') return context.json({error:'replacement_draft_exists',detail:'A replacement draft already exists.'},409);
    if (result?.kind === 'stale') return context.json({error:'schedule_changed',detail:'The step could not be moved. Check the current approved schedule and choose a new time.'},409);
    if (result?.kind === 'invalid-time') return context.json({error:'invalid_schedule_time',detail:result.detail},400);
    return result?context.json(result,201):context.json({error:'not_found'},404);
  });
  routes.get('/campaigns/:id/review', async (context) => {
    const parsed = readParams(context, identifier);
    if ('error' in parsed) return parsed.error;
    const review = await reviewForOperator(parsed.data.id,context.get('operator').id);
    return review ? context.json({ ...subjectTestReport(review, hasPermission(context.get('operator').role, 'report.read')), mediaOrigin }) : context.json({ error: 'not_found' }, 404);
  });
  routes.post('/campaigns/:id/discard', async context => {
    const body = await readJson(context, z.object({revisionId: z.string().min(1).max(200), savedAt: z.number().int().nonnegative()}).strict());
    if ('error' in body) return body.error;
    const discarded = await discardDraft(db, context.req.param('id'), body.data, {type: 'operator', id: context.get('operator').id});
    return discarded ? context.json({status: 'discarded'}) : context.json({error: 'draft_not_discardable', detail: draftDiscardConflict}, 409);
  });
  routes.patch('/campaign-revisions/:id', async (context) => {
    const params = readParams(context, identifier);
    if ('error' in params) return params.error;
    const body = await readJson(context, draftPatch);
    if ('error' in body) return body.error;
    const {savedAt, replacePlainText, ...fields} = body.data;
    const reviewRequested = context.req.query('review') === 'true';
    if ((reviewRequested || replacePlainText) && savedAt === undefined) {
      return context.json({error:'stale_revision', detail:'Open the saved draft and compare your edits before saving.'}, 409);
    }
    const zoneIssues = await authoring.fallbackZoneIssues(fields.steps, params.data.id);
    if (zoneIssues.length) return context.json(invalidZone(zoneIssues), 400);
    const started = performance.now();
    const composition = withSenderAddress(fields);
    const update = await settled(service.updateDraft(params.data.id, composition, reviewRequested, context.get('operator').id,
      savedAt === undefined ? undefined : {review: reviewRequested, expectedAt: savedAt, replacePlainText}));
    const written = performance.now();
    context.header('Server-Timing', `draft_write;dur=${(written-started).toFixed(1)}`);
    if ('refused' in update) return context.json(update.refused, 400);
    const result = update.saved;
    if (result.kind === 'not_found') return context.json({ error: 'not_found' }, 404);
    if (result.kind === 'not_draft') return context.json({ error: 'revision_not_draft' }, 409);
    if (result.kind === 'stale_revision') return context.json({error:'stale_revision',detail:'This draft changed while saving. Reload it and review your changes before saving again.'},409);
    if (result.kind === 'separate_plain_text') return context.json({error:result.kind,detail:'Compare the separate plain text before replacing it.'},409);
    if (result.kind === 'sponsor_link_conflict') return context.json({error:result.kind,detail:'Keep the visible sponsor label and use its link only in the sponsor block.'},409);
    if (result.kind === 'sponsorship_tracking_required') return context.json({error:result.kind,detail:'Keep click tracking enabled for this booked sponsorship.'},409);
    if (result.kind === 'sponsorship_email_required') return context.json({error:result.kind,detail:'Keep an email step for this booked sponsorship.'},409);
    if (result.kind === 'written') {
      const revision = result.revision;
      // Checks must follow the guarded write; the canonical read must follow
      // checks. Keep that order in one request instead of three network trips.
      const checks = await refreshChecks(revision.campaignId, revision.id);
      const checked = performance.now();
      const review = await reviewForOperator(revision.campaignId,context.get('operator').id);
      context.header('Server-Timing', `draft_write;dur=${(written-started).toFixed(1)}, draft_checks;dur=${(checked-written).toFixed(1)}, draft_read;dur=${(performance.now()-checked).toFixed(1)}`);
      return context.json({revision, savedAt: result.savedAt,
        checksRefreshed: checks.kind === 'preview', review});
    }
    if (result.kind === 'updated') return context.json({ revision: result.composition.revision, composition: result.composition, savedAt: result.savedAt });
    return context.json({ error: result.kind }, 409);
  });
  routes.post('/campaigns/:id/approve', async (context) => {
    const parsed = readParams(context, identifier);
    if ('error' in parsed) return parsed.error;
    const result = await service.approvalBlockers(parsed.data.id);
    return result ? context.json(result, 409) : context.json({ error: 'not_found' }, 404);
  });
  routes.post('/campaigns/:id/test-send', async (context) => {
    const parsed = readParams(context, identifier);
    if ('error' in parsed) return parsed.error;
    const result = await service.testSendBlockers(parsed.data.id);
    return result ? context.json(result, 409) : context.json({ error: 'not_found' }, 404);
  });

  return routes;
}
