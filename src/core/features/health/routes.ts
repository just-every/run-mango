import { Hono } from 'hono';

import { runtimeDeploymentHealth } from '@/core/platform/deployment-identity';
import type { AppBindings } from '@/core/shared/platform';
import type { HealthService } from './service';

export function createHealthRoutes(service: HealthService, environment: AppBindings) {
  const routes = new Hono();

  routes.get('/health', async (context) => {
    const health = await service.check(task => context.executionCtx.waitUntil(task));
    context.header('Cache-Control', 'no-store');
    return context.json({ ...runtimeDeploymentHealth(environment), ...health }, health.ok ? 200 : 503);
  });

  return routes;
}
