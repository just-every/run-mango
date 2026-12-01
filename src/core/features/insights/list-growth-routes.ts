import { Hono } from 'hono';
import type { Platform } from '@/core/shared/platform';
import { listGrowth } from './list-growth';
import { growthPeriod } from './growth-period';
import { partnerGrowth } from './partner-growth';

/** Mounted within the native-session and erasure-fenced private API. */
export function createListGrowthRoutes(platform: Platform) {
  const routes = new Hono();
  routes.get('/insights/list-growth',async context => {
    context.header('Cache-Control','no-store');
    const period = growthPeriod(context.req.query());
    if (!period) return context.json({error:'invalid_growth_period',detail:'Choose an ordered UTC day range of at most 366 days.'},400);
    const [local,partners] = await Promise.all([
      listGrowth(platform.database,period.from,period.to),
      partnerGrowth(platform,period.from,period.to),
    ]);
    return context.json({...local,partners});
  });
  return routes;
}
