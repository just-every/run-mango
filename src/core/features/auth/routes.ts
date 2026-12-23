import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { z } from 'zod';
import type { AppBindings } from '@/core/shared/platform';
import { productRoles } from './permissions';
import { AuthError } from '@/vendor/base/operator-auth/index.mjs';
import type { AuthenticatedOperator, createAuthService } from './service';

type AuthService = ReturnType<typeof createAuthService>;
export type AuthVariables = { operator: AuthenticatedOperator };

/** Sign-in mail goes out after the answer, so an answer takes the same time for every address. */
function afterAnswer(context: Context) {
  try {
    const worker = context.executionCtx;
    return typeof worker.waitUntil === 'function' ? (work: Promise<unknown>) => worker.waitUntil(work) : undefined;
  } catch { return undefined; } // Outside a Worker the answer waits for the mail.
}

export function createPublicAuthRoutes(service: AuthService, deployment: AppBindings) {
  const routes = new Hono();
  routes.all('/auth/*', async context => await service.handle(context.req.raw, deployment, afterAnswer(context)) ?? context.notFound());
  routes.all('/.well-known/rer-dependencies', async context => await service.handle(context.req.raw, deployment) ?? context.notFound());
  routes.all('/.well-known/rer-link/*', async context => await service.handle(context.req.raw, deployment) ?? context.notFound());
  // Legacy page links never consume credentials on GET. Base owns new links.
  routes.get('/signin/verify/:token', context => context.redirect('/signin?reason=invalid-or-expired-link', 303));
  routes.post('/api/auth/magic-link', async context => {
    const url = new URL(context.req.url); url.pathname = '/auth/magic-link';
    return await service.handle(new Request(url, context.req.raw), deployment, afterAnswer(context)) ?? context.notFound();
  });
  return routes;
}
export function createOperatorRoutes(service: AuthService, _options: { secureCookie: boolean }) {
  const routes = new Hono<{ Variables: AuthVariables }>();
  routes.get('/operator', context => context.json({ operator: context.get('operator') }));
  routes.get('/operators', async context => context.json({ operators: await service.listOperators(context.req.raw) }));
  routes.post('/operators', async context => {
    try {
      const body = await context.req.json<{email?: unknown}>();
      if (typeof body.email !== 'string') return context.json({ error: 'invalid_request' }, 400);
      return context.json({ operator: await service.inviteOperator(context.req.raw, body.email) }, 201);
    } catch (error) { return context.json({ error: error instanceof Error ? error.message : 'operator_invitation_failed' }, error instanceof AuthError ? error.status as ContentfulStatusCode : 400); }
  });
  routes.put('/operators/:id/role', async context => {
    const parsed=z.object({role:z.enum(productRoles),unmaskedContacts:z.boolean().default(false)}).strict().safeParse(await context.req.json().catch(()=>null));
    if(!parsed.success)return context.json({error:'invalid_role'},400);
    try { await service.setProductRole(context.req.raw,context.req.param('id'),parsed.data.role,parsed.data.unmaskedContacts); return context.json({status:'role-saved'}); }
    catch(error){ return context.json({error:error instanceof AuthError?error.code:'role_change_failed'},error instanceof AuthError?error.status as ContentfulStatusCode:409); }
  });
  routes.delete('/operators/:id', async context => {
    try {
      await service.removeOperator(context.req.raw, context.req.param('id'));
      if (context.req.param('id') === context.get('operator').id) {
        const result = await service.signOut(new Request(context.req.raw, { method: 'POST' }));
        context.header('Set-Cookie', result.cookie);
        if (result.proofCookie) context.header('Set-Cookie', result.proofCookie, { append: true });
      }
      return context.body(null, 204);
    }
    catch (error) { return context.json({ error: error instanceof Error ? error.message : 'operator_removal_failed' }, error instanceof AuthError ? error.status as ContentfulStatusCode : 400); }
  });
  routes.post('/auth/signout', async context => {
    const result = await service.signOut(context.req.raw);
    context.header('Set-Cookie', result.cookie);
    if (result.proofCookie) context.header('Set-Cookie', result.proofCookie, { append: true });
    return context.body(null, 204);
  });
  return routes;
}
