import { Hono } from 'hono';
import { z } from 'zod';
import { readParams } from '@/core/api/input';
import type { Database } from '@/core/platform/db/client';
import { campaignReportCsv, campaignReportCsvResponse } from './campaign-recipient-csv';
import { listSponsoredIssues, sponsorshipReport } from './sponsorship-report';

const reportId = z.object({ id: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/) });
const reportQuery = z.object({ format: z.literal('csv').optional() }).strict();

export function sponsorshipReportRoutes(database: Database) {
  const routes = new Hono();
  routes.get('/insights/sponsorships', async context => {
    context.header('Cache-Control', 'no-store');
    return context.json({ issues: await listSponsoredIssues(database) });
  });
  routes.get('/insights/sponsorships/:id', async context => {
    const params = readParams(context, reportId);
    if ('error' in params) return params.error;
    const query = reportQuery.safeParse(context.req.query());
    if (!query.success) return context.json({ error: 'invalid_report_filter' }, 400);
    const report = await sponsorshipReport(database, params.data.id);
    if (!report) return context.json({ error: 'not_found' }, 404);
    if (query.data.format === 'csv') {
      const csv = campaignReportCsv(['Issue', 'Sponsor', 'Recorded human clicks'],
        [[report.issueName, report.sponsorName, report.clicks]]);
      return campaignReportCsvResponse(csv, 'newsletter-sponsorship.csv');
    }
    context.header('Cache-Control', 'no-store');
    return context.json(report);
  });
  return routes;
}
