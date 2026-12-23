import { Hono } from 'hono';
import type { Platform } from '@/core/shared/platform';
import type { AuthVariables } from '../../auth/routes';
import { effectiveRole } from '../../auth/product-roles';
import { SenderAuthorityChanged, senderWriteAuthority, senderWriteGuard } from '../../settings/sender-authority';
import { audienceImportContext } from '../import-service';
import { AnswersRefused, answersSchema, saveAnswers } from './answers';
import { listAgentPlans, readAgentPlan, type AgentPlan } from './manifest';
import { standing } from './run';

/** The owner's side of an import an agent prepared: what it holds, and the owner's own word about consent. */
export function agentImportRoutes(platform: Platform) {
  const routes = new Hono<{ Variables: AuthVariables }>(), db = platform.database.$client;
  const shown = async (plan: AgentPlan, principalId: string, request: Request) => {
    const { manifest, id } = plan, { counts, groups, stopsMail } = manifest.review;
    const { state, done, total } = await standing({ platform, principalId, context: await audienceImportContext(platform, principalId, request) }, plan);
    return { id, agent: manifest.agent.name, plannedAt: manifest.plannedAt, state, done, total, files: manifest.files.map(file => file.name), counts, groups, stopsMail,
      answers: manifest.answers ?? null, readAgain: Boolean(manifest.answers && manifest.answers.at > (manifest.startedAt ?? manifest.plannedAt)) };
  };
  routes.get('/audience/import-plans', async c => {
    const owner = c.get('operator');
    // An agent works for the owner, so nobody else has one of these.
    if (owner.role !== 'owner') return c.json({ plans: [] });
    // A repeat of the same files replaces the earlier attempt here.
    const plans = (await listAgentPlans(db, owner.id)).filter((plan, index, all) => !all.some(other => other.manifest.content === plan.manifest.content && other.manifest.attempt > plan.manifest.attempt));
    return c.json({ plans: await Promise.all(plans.slice(0, 5).map(plan => shown(plan, owner.id, c.req.raw))) });
  });
  routes.put('/audience/import-plans/:id/answers', async c => {
    const owner = c.get('operator');
    if (owner.role !== 'owner') return c.json({ error: 'owner_required' }, 403);
    const input = answersSchema.safeParse(await c.req.json().catch(() => null));
    if (!input.success) return c.json({ error: 'invalid_answers' }, 400);
    const plan = await readAgentPlan(db, owner.id, c.req.param('id'));
    if (!plan) return c.json({ error: 'plan_not_found' }, 404);
    try {
      const session = await senderWriteAuthority(platform, c.req.raw, owner.id), now = Date.now();
      const guard = db.prepare(`SELECT json_extract('[]','$[mango_authority_lost') WHERE NOT (${senderWriteGuard} AND EXISTS(SELECT 1 FROM oa_operators n LEFT JOIN operator_product_roles r ON r.operator_id=n.id
        WHERE n.id=? AND n.role='owner' AND n.status='active' AND ${effectiveRole}='owner'))`).bind(session.sessionId, owner.id, session.version, now, owner.id);
      await saveAnswers(db, plan, input.data, owner, c.req.raw, platform.config.local === true, guard, now);
      return c.json({ plan: await shown((await readAgentPlan(db, owner.id, plan.id))!, owner.id, c.req.raw) });
    } catch (error) {
      if (error instanceof AnswersRefused) return c.json({ error: 'answers_refused', detail: error.message }, 409);
      if (error instanceof SenderAuthorityChanged || error instanceof Error && error.message.includes('$[mango_authority_lost')) return c.json({ error: 'authority_changed' }, 403);
      throw error;
    }
  });
  return routes;
}
