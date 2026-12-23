import { EmailTooLargeError } from '@/core/features/campaigns/email-size';
import {attestationsSchema,wordingVersion} from './incumbent-policy';
import {withLastAnswers} from './last-answers';
import {revokeAttestation} from './incumbent-attestation';
import { Hono, type Context } from 'hono';
import type { AuthVariables } from '@/core/features/auth/routes';
import type { Platform } from '@/core/shared/platform';
import { audienceImportContext } from '@/core/features/audience/import-service';
import { sharedAudienceImport } from '@/core/features/audience/import-authority';
import { importConflict } from '@/core/features/audience/import-conflict';
import { readD1ImportStream } from '@/vendor/base/import-kit/src/d1/index';
import { archiveLimits } from './archive-limits';
import { normalizeConsent } from './archive-review';
import { ArchiveReviewStale, createArchiveService, type ArchiveRecord } from './archive-service';
import { archiveReport } from './archive-report';
import { copyHistory } from './archive-drafts';
import { hasPermission } from '@/core/features/auth/permissions';
import { newsletterCopiesPath, outsideOverlap, overlapInput } from './outside-overlap';
import { ArchiveRefused } from './zip-reader';

type RouteContext = Context<{ Variables: AuthVariables }>;
const archivePagePurpose = 'move-in-archives';
const megabytes = (bytes: number) => `${Math.round(bytes / 104857.6) / 10} MB`;
const tooLarge = (size?: number) => ({ error: 'archive_too_large', detail: `${size ? `This archive is ${megabytes(size)}. ` : ''}Mango reads an account export of up to ${megabytes(archiveLimits.archiveBytes)} in one go. Unzip it and import the audience CSV files individually under Import contacts, or export again with a shorter time frame and without the gallery.` });

const tooMuchText = { error: 'archive_too_large', detail: `The files inside this ZIP expand to more text than the ${megabytes(archiveLimits.retainedTextBytes)} Mango reads in one go, usually because of reports/granular_activity. Take that folder out of the ZIP and preview it again, or export again without Reports. Audiences, emails and templates still come in. Without it, past clicks and open estimates are unknown in Mango, not zero.` };

/** The archive and its fields from a multipart upload, refusing an oversized body by its declared length without keeping it. */
async function upload(context: RouteContext) {
  const declared = Number(context.req.header('content-length') ?? 0);
  if (declared > archiveLimits.archiveBytes + 256 * 1024) {
    // Answer once the upload has arrived: a server that closes its connection
    // under an unread body resets the client, which can lose this plain message
    // before reading it. The body streams to nowhere; nothing is held.
    await context.req.raw.body?.pipeTo(new WritableStream());
    return { response: context.json(tooLarge(declared), 413) };
  }
  const form = await context.req.raw.formData().catch(() => null);
  const file = form?.get('archive');
  if (!form || !(file instanceof File)) return { response: context.json({ error: 'invalid_archive', detail: 'Choose a .zip account export.' }, 400) };
  if (file.size > archiveLimits.archiveBytes) return { response: context.json(tooLarge(file.size), 413) };
  let consent: unknown = {};
  try { consent = JSON.parse(String(form.get('consent') ?? '{}')); } catch { return { response: context.json({ error: 'invalid_archive', detail: 'Consent evidence could not be read.' }, 400) }; }
  let attestations;try{attestations=attestationsSchema.parse(JSON.parse(String(form.get('attestations')??'[]')));}catch{return {response:context.json({error:'invalid_attestation',detail:'Each source needs valid separate attestation answers.'},400)};}
  return { attestations,name: file.name.slice(0, 200) || 'archive.zip', bytes: new Uint8Array(await file.arrayBuffer()), consent: normalizeConsent(consent), fingerprint: String(form.get('fingerprint') ?? '') };
}
function refused(context: RouteContext, error: unknown) {
  if (error instanceof ArchiveRefused) {
    if (error.code === 'retained-text-too-large') return context.json(tooMuchText, 413);
    if (error.code === 'archive-too-large') return context.json(tooLarge(), 413);
    return context.json({ error: 'archive_refused', code: error.code, detail: error.message, ...(error.entry ? { entry: error.entry } : {}) }, 400);
  }
  if (error instanceof ArchiveReviewStale) return context.json({ error: 'review_stale', detail: error.message }, 409);
  return context.json({ error: 'archive_failed', detail: error instanceof Error ? error.message : 'The archive could not be imported.' }, 400);
}

export function createMoveInRoutes(platform: Platform) {
  const routes = new Hono<{ Variables: AuthVariables }>();
  const service = createArchiveService(platform);
  const view = async (archive: ArchiveRecord, context: RouteContext) => {
    let audience: { state: string; checkpoint: number; total: number } | null = null;
    if (archive.audience_stream) {
      const authority = await audienceImportContext(platform, context.get('operator').id, context.req.raw);
      try {
        const job = await readD1ImportStream(archive.audience_stream, await sharedAudienceImport(archive.audience_stream, authority));
        audience = job ? { state: job.state, checkpoint: job.checkpoint, total: job.total } : null;
      } catch (error) {
        // Contact erasure withdraws the stream while retaining the reconciliation report.
        if (error instanceof Error && error.message === 'IMPORT_JOB_NOT_FOUND') return null;
        throw error;
      }
    }
    return { id: archive.id, name: archive.name, sha256: archive.sha256, size: archive.size, state: archive.state, createdAt: archive.created_at, appliedAt: archive.applied_at, undoneAt: archive.undone_at,
      summary: service.summary(archive), undo: archive.undo_json ? JSON.parse(archive.undo_json) : null, progress: { contentDone: archive.content_done, contentTotal: archive.content_total, audience } };
  };
  const read = (context: RouteContext) => service.read(context.req.param('id')!);

  routes.post('/audience/archive-preview', async context => {
    const input = await upload(context);
    if ('response' in input) return input.response;
    try {
      const operatorId = context.get('operator').id, review = await service.review(input.name, input.bytes, input.consent, operatorId, context.req.raw,input.attestations);
      const attestationSources = await withLastAnswers(platform.database.$client, review.summary.attestationSources ?? [], operatorId, () => wordingVersion());
      return context.json({ ...review, summary: { ...review.summary, attestationSources } });
    }
    catch (error) { return refused(context, error); }
  });
  routes.post('/audience/archives', async context => {
    const input = await upload(context);
    if ('response' in input) return input.response;
    if (!input.fingerprint) return context.json({ error: 'review_required', detail: 'Preview the archive before importing it.' }, 400);
    try {
      const result = await service.apply(input.name, input.bytes, input.consent, input.fingerprint, context.get('operator').id, context.req.raw,input.attestations,context.get('operator').role);
      return context.json({ archive: await view(result.archive, context), repeated: result.repeated });
    } catch (error) { return refused(context, error); }
  });
  routes.post('/audience/attestations/:id/revoke',async context=>{
    const operator=context.get('operator');if(!['owner','admin'].includes(operator.role))return context.json({error:'forbidden'},403);
    const id=context.req.param('id');if(!await platform.database.$client.prepare('SELECT 1 FROM consent_attestations WHERE id=?').bind(id).first())return context.json({error:'not_found'},404);
    await revokeAttestation(platform.database.$client,id,operator.id);return context.json({revoked:true});
  });
  routes.get('/audience/archives', async context => {
    const query = new URL(context.req.url).searchParams;
    let before;
    if (query.size) {
      const cursor = query.get('cursor');
      if (query.size !== 1 || !cursor || cursor.length > 512 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(cursor))
        return context.json({ error: 'invalid_request' }, 400);
      const position = await platform.publicTokens.verify(cursor, archivePagePurpose).catch(() => null);
      if (!position) return context.json({ error: 'invalid_request' }, 400);
      const [createdAt, id] = position.id.split(':');
      before = { createdAt: Number(createdAt), id };
    }
    const { records, hasMore } = await service.list(before);
    const archives = (await Promise.all(records.map(archive => view(archive, context)))).filter(archive => archive !== null);
    // Advance past the last scanned row even on an empty page. Encrypt its
    // position because erasure can hide that archive from the operator.
    const last = records.at(-1);
    const nextCursor = hasMore && last ? await platform.publicTokens.issue({
      purpose: archivePagePurpose, id: `${last.created_at}:${last.id}`, expiresAt: new Date(Date.now() + 86_400_000),
    }) : null;
    return context.json({ archives, nextCursor });
  });
  routes.get('/audience/archives/:id', async context => {
    const archive = await read(context);
    if (!archive) return context.json({ error: 'not_found' }, 404);
    const visible = await view(archive, context);
    if (!visible) return context.json({ error: 'not_found' }, 404);
    return context.json({ archive: visible, entries: await service.entries(archive.id), content: await service.content(archive.id) });
  });
  for (const action of ['continue', 'undo'] as const) routes.post(`/audience/archives/:id/${action}`, async context => {
    try {
      const archive = await service[action](context.req.param('id'), context.get('operator').id, context.req.raw);
      return archive ? context.json({ archive: await view(archive, context) }) : context.json({ error: 'not_found' }, 404);
    } catch (error) { return context.json({ error: 'archive_conflict', ...importConflict(error, action) }, 409); }
  });
  routes.post('/audience/archives/:id/newsletter-overlap', async context => {
    const operator = context.get('operator');
    if (!hasPermission(operator.role, 'audience.import') || !hasPermission(operator.role, 'report.read'))
      return context.json({ error: 'forbidden' }, 403);
    const parsed = overlapInput.safeParse(await context.req.json().catch(() => null));
    const id = context.req.param('id');
    if (!parsed.success || !/^[0-9A-HJKMNP-TV-Z]{26}$/.test(id) || new URL(context.req.url).search)
      return context.json({ error: 'invalid_request' }, 400);
    // Never return parser diagnostics, filenames or original rows.
    const result = await outsideOverlap(platform, context.req.raw, operator.id, id, parsed.data, async (path, ordinal) => {
      const archive = await read(context);
      if (!archive || archive.state !== 'applied' || archive.sha256 !== parsed.data.archiveSha256) return null;
      const visible = await view(archive, context);
      if (!visible || (archive.audience_stream && visible.progress.audience?.state !== 'completed')) return null;
      return service.originalReport(archive, path, ordinal);
    }).catch(() => null);
    return context.json(result ?? { status: 'unavailable', matchedRecipients: null });
  });
  routes.get('/audience/archives/:id/report', async context => {
    const archive = await read(context);
    if (!archive) return context.json({ error: 'not_found' }, 404);
    const operator = context.get('operator');
    const comparable = hasPermission(operator.role, 'audience.import') && hasPermission(operator.role, 'report.read') && await view(archive, context);
    const entry = comparable ? (await service.entries(archive.id)).find(item => item.path === newsletterCopiesPath && item.part === 'raw:reports') : undefined;
    const report = await archiveReport(platform.database.$client, archive, await service.content(archive.id) as never, entry?.sha256 as string | undefined);
    return new Response(report, { headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': `attachment; filename="move-in-${archive.id}.md"`, 'Cache-Control': 'no-store' } });
  });
  routes.get('/imported-history/:id', async context => {
    const record = await platform.database.$client.prepare("SELECT id,archive_id,kind,source_path,source_row,title,subject,sent_at_source,html,text,removed_json,flagged_json,merge_tags_json,state FROM move_in_content WHERE id=? AND kind='history'").bind(context.req.param('id')).first();
    return record ? context.json({ record }) : context.json({ error: 'not_found' }, 404);
  });
  routes.post('/imported-history/:id/copy', async context => {
    try {
      const draft = await copyHistory(platform, context.req.param('id'), context.get('operator').id);
      return draft ? context.json(draft, 201) : context.json({ error: 'not_found' }, 404);
    } catch (error) {
      if (error instanceof EmailTooLargeError) return context.json({error:'email_too_large',detail:error.message,size:error.size},400);
      throw error;
    }
  });
  return routes;
}
