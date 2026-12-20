import type { AuthVariables } from '@/core/features/auth/routes';
import { campaignEligibility } from './campaign-eligibility';
import {complianceReport} from './compliance-report';
import {savedReportRoutes} from './saved-report-routes';
import {overviewQuery,overviewPeriod} from './overview-period';
import { createListGrowthRoutes } from './list-growth-routes';
import { createRetentionRoutes } from './retention-routes';
import { createCampaignReportRoutes } from './campaign-report-routes';
import { createCampaignPerformanceRoutes } from './campaign-performance-routes';
import { sponsorshipReportRoutes } from './sponsorship-report-routes';
import type { Database } from '@/core/platform/db/client';
import { Hono } from 'hono';
import { signupFormsReport } from './signup-forms-report';

import type { createInsightsService } from './service';

export function createInsightsRoutes(service: ReturnType<typeof createInsightsService>, database:Database) {
  const routes = new Hono<{Variables: AuthVariables}>();
  routes.route('/',savedReportRoutes(database));
  routes.route('/',createCampaignReportRoutes(database));
  routes.route('/',createCampaignPerformanceRoutes(database));
  routes.route('/',sponsorshipReportRoutes(database));
  routes.route('/',createRetentionRoutes(database));
  routes.route('/',createListGrowthRoutes(database));
  routes.get('/insights/signup-forms', async context => {
    context.header('Cache-Control','no-store');
    return context.json(await signupFormsReport(database.$client));
  });
  routes.get('/insights', async context => {
    const parsed=overviewQuery.safeParse(context.req.query());
    if(!parsed.success)return context.json({error:'invalid_overview_period'},400);
    let period;try{period=overviewPeriod(parsed.data);}catch{return context.json({error:'invalid_overview_period'},400);}
    context.header('Cache-Control','no-store');
    return context.json(await service.list(period));
  });
  routes.get('/campaigns/:id/results', async context => {
    const id = context.req.param('id');
    const revisions = context.req.queries('eligibilityRevisionId');
    if (!revisions) return context.json(await service.campaignResult(id));
    context.header('Cache-Control', 'no-store');
    if (context.get('operator').role !== 'owner') return context.json({error:'owner_required'}, 403);
    if (revisions.length !== 1 || !revisions[0].trim() || revisions[0].length > 200 || id.length > 200) {
      return context.json({error:'invalid_revision'}, 400);
    }
    const report = await campaignEligibility(database, id, revisions[0]);
    return report ? context.json(report) : context.json({error:'not_found'}, 404);
  });
  routes.get('/insights/deliverability', async (context) => {
    const windowDays = Number(context.req.query('windowDays') ?? service.reportingWindowDays);
    if (!Number.isInteger(windowDays) || windowDays < 1 || windowDays > 365) {
      return context.json({ error: 'invalid_reporting_window' }, 400);
    }
    const now=new Date();
    const [senders,mailboxes]=await Promise.all([service.deliverability(windowDays,now),service.mailboxes(windowDays,now)]);
    const compliance=await complianceReport(database,senders,windowDays,now);
    context.header('Cache-Control','no-store');
    return context.json({windowDays,senders,mailboxes,compliance});
  });
  return routes;
}
