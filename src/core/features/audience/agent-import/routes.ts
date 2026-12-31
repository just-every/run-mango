import { Hono } from 'hono';
import type { Platform } from '@/core/shared/platform';
import type { AuthVariables } from '../../auth/routes';
import { effectiveRole } from '../../auth/product-roles';
import { wordingVersion } from '../../move-in/incumbent-policy';
import { withLastAnswers } from '../../move-in/last-answers';
import { csvCounts, previewRows } from '../../move-in/csv-review';
import { SenderAuthorityChanged, senderWriteAuthority, senderWriteGuard } from '../../settings/sender-authority';
import { audienceImportContext } from '../import-service';
import { AnswersRefused, answersSchema, saveAnswers } from './answers';
import { agentStream, answersChanged, listAgentPlans, readAgentPlan, type AgentPlan } from './manifest';
import { storedFiles } from './files';
import { reviewAgentFiles } from './review';
import { standing } from './run';
import { withdrawAgentPlan } from './settle';

/** The owner's side of an import an agent prepared: what it holds, and the owner's own word about consent. */
export function agentImportRoutes(platform: Platform) {
  const routes = new Hono<{ Variables: AuthVariables }>(), db = platform.database.$client;
  const shown = async (plan: AgentPlan, principalId: string, request: Request) => {
    const { manifest, id } = plan, { counts, groups, stopsMail } = manifest.review;
    const { state, done, total } = await standing({ platform, principalId, context: await audienceImportContext(platform, principalId, request) }, plan);
    const waiting = !manifest.settled && !manifest.undoAt && !await agentStream(db, principalId, id);
    return { id, agent: manifest.agent.name, plannedAt: manifest.plannedAt, state, done, total, canWithdraw: waiting, withdrawnBy: manifest.settled?.withdrawnBy ?? null, files: manifest.files.map(file => file.name), counts, stopsMail,
      standalone: manifest.standalone, canInspect: waiting && !manifest.startedAt && Boolean(manifest.chunks), evidence: manifest.review.evidenceKinds,
      groups: manifest.answers ? groups : await withLastAnswers(db, groups, principalId, key => wordingVersion(key.slice(0, key.indexOf(':')))),
      answers: manifest.answers ?? null, readAgain: answersChanged(manifest) };
  };
  /** Aborts a write unless the owner's session still stands and is still the owner's. */
  const ownerGuard = async (request: Request, ownerId: string, now: number) => {
    const session = await senderWriteAuthority(platform, request, ownerId);
    return db.prepare(`SELECT json_extract('[]','$[mango_authority_lost') WHERE NOT (${senderWriteGuard} AND EXISTS(SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
      WHERE n.id=? AND n.role='owner' AND n.status='active' AND ${effectiveRole}='owner'))`).bind(session.sessionId, ownerId, session.version, now, ownerId);
  };
  const authorityLost = (error: unknown) => error instanceof SenderAuthorityChanged || error instanceof Error && error.message.includes('$[mango_authority_lost');
  routes.get('/audience/import-plans', async c => {
    const owner = c.get('operator');
    // An agent works for the owner, so nobody else has one of these.
    if (owner.role !== 'owner') return c.json({ plans: [] });
    const selected = c.req.query('plan');
    if (selected !== undefined) {
      const plan = /^[0-9a-f]{64}$/.test(selected) && await readAgentPlan(db, owner.id, selected);
      return c.json({ plans: plan ? [await shown(plan, owner.id, c.req.raw)] : [] });
    }
    // A repeat of the same files replaces the earlier attempt here.
    const plans = (await listAgentPlans(db, owner.id)).filter((plan, index, all) => !all.some(other => other.manifest.content === plan.manifest.content && other.manifest.attempt > plan.manifest.attempt));
    return c.json({ plans: await Promise.all(plans.slice(0, 5).map(plan => shown(plan, owner.id, c.req.raw))) });
  });
  // Show the owner the actual stored rows and mappings. They never enter the agent's
  // counts, the permanent manifest or a second, independently applicable import.
  routes.get('/audience/import-plans/:id/preview', async c => {
    const owner = c.get('operator');
    if (owner.role !== 'owner') return c.json({ error: 'owner_required' }, 403);
    const plan = await readAgentPlan(db, owner.id, c.req.param('id'));
    if (!plan || plan.manifest.undoAt || plan.manifest.settled) return c.json({ error: 'plan_not_found' }, 404);
    const files = await storedFiles(db, plan.id, plan.manifest.chunks);
    if (!files) return c.json({ error: 'files_gone' }, 409);
    const context = await audienceImportContext(platform, owner.id, c.req.raw);
    const result = await reviewAgentFiles(platform, plan.id, plan.manifest.content, files, plan.manifest.answers, context);
    const rows = previewRows(result.plan);
    c.header('Cache-Control','no-store');
    return c.json({ rows, fingerprint: plan.id, counts: csvCounts(result.plan), evidenceKinds: result.review.evidenceKinds,
      stopsMail: result.review.stopsMail, warnings: rows.flatMap(row => row.warnings),
      columns: result.review.columns.map(({ file, columns, used }) => ({ name: file, headers: columns, mapping: used })) });
  });
  routes.put('/audience/import-plans/:id/answers', async c => {
    const owner = c.get('operator');
    if (owner.role !== 'owner') return c.json({ error: 'owner_required' }, 403);
    const input = answersSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'invalid_answers' }, 400);
    const plan = await readAgentPlan(db, owner.id, c.req.param('id'));
    if (!plan) return c.json({ error: 'plan_not_found' }, 404);
    try {
      const now = Date.now(), guard = await ownerGuard(c.req.raw, owner.id, now);
      await saveAnswers(db, plan, input.data, owner, c.req.raw, platform.config.local === true, guard, now);
      return c.json({ plan: await shown((await readAgentPlan(db, owner.id, plan.id))!, owner.id, c.req.raw) });
    } catch (error) {
      if (error instanceof AnswersRefused) return c.json({ error: 'answers_refused', detail: error.message }, 409);
      if (error instanceof Error && error.message.includes('$[mango_import_moved_on')) return c.json({ error: 'answers_refused', detail: 'This import no longer accepts answers. Reload the page to see where it stands.' }, 409);
      if (authorityLost(error)) return c.json({ error: 'authority_changed' }, 403);
      throw error;
    }
  });
  routes.post('/audience/import-plans/:id/withdraw', async c => {
    const owner = c.get('operator');
    if (owner.role !== 'owner') return c.json({ error: 'owner_required' }, 403);
    const read = () => readAgentPlan(db, owner.id, c.req.param('id')), plan = await read();
    if (!plan) return c.json({ error: 'plan_not_found' }, 404);
    try {
      const now = Date.now();
      if (!plan.manifest.settled?.withdrawnBy) await withdrawAgentPlan(platform, plan, owner.id, await ownerGuard(c.req.raw, owner.id, now), now);
      return c.json({ plan: await shown((await read())!, owner.id, c.req.raw) });
    } catch (error) {
      if (authorityLost(error)) return c.json({ error: 'authority_changed' }, 403);
      const after = (await read())?.manifest;
      if (after?.settled?.withdrawnBy) return c.json({ plan: await shown((await read())!, owner.id, c.req.raw) });
      if (error instanceof Error && error.message.includes('$[mango_import_moved_on')) return c.json({ error: 'import_started', detail: 'This import has already started or was taken back, so it was not withdrawn. If it started, you can undo it under Imports.' }, 409);
      throw error;
    }
  });
  return routes;
}
