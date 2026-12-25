import type { AuthenticatedOperator } from '@/core/features/auth/service';
import { withErasureWriteFence } from '@/core/features/audience/erasure/write-fence';
import { currentPlatform, initialReads, initialReadOnce, requestApi } from './request-platform';
import { retireTransfers } from '@/core/features/portability/retire-transfers';
import { loadLinkHosts } from '@/core/features/settings/link-hosts';
import { pendingErasure } from '@/core/features/audience/erasure/maintenance';
import { hasPermission, requiredPermission } from '@/core/features/auth/permissions';
import { campaignCalendarPath, isCalendarDate } from '@/core/features/campaigns/calendar';
type Json = null | boolean | number | string | Json[] | {[key: string]: Json};

// Only the resources mounted by this page travel with its fresh server render.
// This is a request snapshot, never a cross-navigation or cross-session cache.
function pathsFor(pathname: string, search: string, role: AuthenticatedOperator['role']) {
  switch (pathname) {
    // The Desk's work and urgent lines arrive in the first render; a read the role may not make is left out.
    case '/app': return ['/api/decision-desk', '/api/campaigns', '/api/campaign-approval-requests', '/api/sending-alert', '/api/settings/sender/renewal', '/api/audience/signup/refusals']
      .filter(path => hasPermission(role, requiredPermission('GET', path)));
    case '/app/campaigns': {
      const input = new URLSearchParams(search), filters = new URLSearchParams();
      for (const key of ['state', 'channel']) if (input.get(key)) filters.set(key, input.get(key)!);
      const view = input.get('view'), date = input.get('date');
      const calendar = view === 'week' || view === 'month' ? [campaignCalendarPath(view, isCalendarDate(date) ? date : undefined)] : [];
      return [`/api/campaigns${filters.size ? `?${filters}` : ''}`, '/api/campaign-starters', '/api/decision-desk', ...calendar];
    }
    case '/app/audience': return ['/api/audience', '/api/audience/segments', '/api/audience/signup',
      ...(hasPermission(role, 'settings.manage') ? ['/api/audience/referrals'] : [])];
    case '/app/audience/import': return ['/api/audience/import-presets', '/api/audience/imports', '/api/audience/archives', '/api/audience/import-plans', '/api/audience/import-left'];
    case '/app/switch-on': return ['/api/switch-on?days=30'].filter(path => hasPermission(role, requiredPermission('GET', path)));
    case '/app/insights': return ['/api/insights', '/api/insights/open-tracking', '/api/insights/deliverability', '/api/insights/sponsorships'];
    case '/app/flows': return ['/api/flow-drafts', '/api/flow-drafts/starters']
      .filter(path => hasPermission(role, requiredPermission('GET', path)));
    case '/app/store': return ['/api/store'];
    case '/app/settings': return ['/api/operator', '/api/settings/providers', '/api/settings/campaign-approval', '/api/settings/sender', '/api/settings/newsletter-time-zone', '/api/settings/link-hosts','/api/operators', '/api/settings/audience-exclusions', '/api/settings/properties', '/api/settings/woocommerce', '/api/settings/integrations/reviews-loyalty', '/api/audience/signup-allowance', '/api/audience/signup', '/api/audience/signup/refusals', '/api/settings/opt-in', '/api/settings/subscriber-preferences', '/api/settings/analytics', '/api/settings/analytics/campaigns', '/api/settings/integrations/audit?limit=50&cursor=0', ...(hasPermission(role, 'settings.manage') ? ['/api/settings/brand-kit'] : []), ...(hasPermission(role, 'holdout.manage') ? ['/api/settings/global-holdout'] : [])];
  }
  const campaign = /^\/app\/campaigns\/([^/]+)(?:\/(review|scheduled))?$/.exec(pathname);
  if (campaign) {
    const base = `/api/campaigns/${encodeURIComponent(decodeURIComponent(campaign[1]))}`;
    return campaign[2] === 'review' ? [`${base}/review`, '/api/audience/segments', `${base}/design-jobs`] : [base];
  }
  const contact = /^\/app\/audience\/([^/]+)$/.exec(pathname);
  return contact ? [`/api/contacts/${encodeURIComponent(decodeURIComponent(contact[1]))}`] : [];
}

export async function readPageResources(data: {pathname: string; search: string}, operator: AuthenticatedOperator) {
    const read = requestApi.getStore();
    if (!read) throw new Error('Missing request API.');
    const platform = currentPlatform();
    return initialReads.run({operator, once: new Map()}, () => {
      // These independent admission reads must finish before resource work,
      // but need not wait for each other or the erasure-generation read.
      // Hono consumes the original promises in its existing guard order.
      const preparation = Promise.allSettled([
        initialReadOnce('retire-transfers', () => retireTransfers(platform.database.$client, {ASSETS_BUCKET: platform.blobs})),
        initialReadOnce('link-hosts', () => loadLinkHosts(platform)),
        initialReadOnce('pending-erasure', () => pendingErasure(platform.database.$client)),
      ]);
      return withErasureWriteFence(platform.database.$client, async () => {
        await preparation;
        const entries = await Promise.all([...pathsFor(data.pathname, data.search, operator.role), '/auth/environment'].map(async path => {
          const response = await read(path);
          // Existing resource error handling remains authoritative on failed reads.
          return response.ok ? [path, await response.json() as Json] as const : undefined;
        }));
        return Object.fromEntries(entries.filter(entry => entry !== undefined));
      });
    });
}
