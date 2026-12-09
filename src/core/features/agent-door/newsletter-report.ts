import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { campaignPerformance } from '@/core/features/insights/campaign-performance-query'
import { listGrowth } from '@/core/features/insights/list-growth'
import type { NewsletterDesk } from './newsletter-desk.ts'

const day = (offset: number) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10)

/** How the email list stands: counts by status and the last 30 days' joins and leaves by source. Never an address. */
async function listStanding(work: NewsletterDesk) {
  const database = work.services.database
  const [statuses, growth] = await Promise.all([
    database.$client.prepare('SELECT email_status status, COUNT(*) count FROM contacts WHERE email IS NOT NULL GROUP BY email_status').all<{ status: string; count: number }>(),
    listGrowth(database, day(29), day(0)),
  ])
  const email = growth.channels.find(channel => channel.channel === 'email')
  const changes = new Map<string, { kind: string; source: string; count: number }>()
  for (const row of growth.rows.filter(row => row.channel === 'email')) {
    const key = `${row.kind}\u0000${row.source}`, entry = changes.get(key) ?? { kind: row.kind, source: row.source, count: 0 }
    entry.count += row.count; changes.set(key, entry)
  }
  return {
    contacts_by_status: Object.fromEntries(statuses.results.map(row => [row.status, Number(row.count)])),
    last_30_days: { from: growth.from, to: growth.to, subscribed_at_start: email?.opening ?? null, subscribed_at_end: email?.closing ?? null, net: email?.net ?? 0, changes: [...changes.values()] },
  }
}

/** The newest issues with their state and, once sent, the provider's counts. */
async function issues(work: NewsletterDesk, limit: number) {
  const [collection, performance] = await Promise.all([
    work.services.campaignService.listCampaigns(),
    campaignPerformance(work.services.database, { channel: 'email' }),
  ])
  const results = new Map(performance.rows.filter(row => row.activeRevision).map(row => [row.campaignId, row]))
  return collection.campaigns.slice(0, limit).map(campaign => {
    // A draft has no results yet; a scheduled or sent issue has the provider's counts so far.
    const result = campaign.state === 'draft' ? undefined : results.get(campaign.id)
    return {
      campaign_id: campaign.id, name: campaign.name, state: campaign.state, updated_at: campaign.updatedAt,
      planned_at: campaign.plannedAt, next_send_at: campaign.nextScheduledAt, last_outcome_at: campaign.lastOutcomeAt,
      ...(campaign.state === 'draft' ? { review_url: work.reviewUrl(campaign.id) } : {}),
      ...(result ? { results: { recipients: result.recipients, delivered: result.delivered, unique_clicks: result.uniqueClicks, click_rate: result.clickRate,
        unsubscribes: result.unsubscribes, complaints: result.complaints, ...(result.openRateEstimate === undefined ? {} : { open_rate_estimate: result.openRateEstimate }) } } : {}),
    }
  })
}

/** The newsletter's standing for a weekly read: the list and how past issues did, in counts only. */
export function newsletterReport(desk: () => NewsletterDesk) {
  return defineTool({
    name: 'mango.newsletter.report',
    title: 'Read the list and past issues',
    description: 'Read how the newsletter stands: email contacts by status (subscribed, unsubscribed, suppressed and the rest), the last 30 days\' subscribers in and out by source, '
      + 'and the newest issues (drafts waiting for the owner, scheduled and sent) with each sent issue\'s recipients, deliveries, clicks, unsubscribes and complaints. '
      + 'Counts only: no subscriber address or name is returned. Opens are an estimate and only appear when the owner turned open tracking on.',
    scope: 'reports:read',
    readOnly: true,
    classes: ['standard'],
    clauses: ['CONT-002', 'RESULT-001', 'REPORT-002', 'SURFACE-007'],
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many of the newest issues to return; 10 when left out.' } },
      additionalProperties: false,
    },
    outputSchema: { type: 'object' },
    classify: () => [{ class: 'standard', facts: { measure: 1 } }],
    async run(args) {
      const work = desk()
      const [list, recent] = await Promise.all([listStanding(work), issues(work, typeof args.limit === 'number' ? args.limit : 10)])
      return { result: { list, issues: recent, note: 'Delivered and clicks are the provider\'s signed events; sending acceptance is not delivery.' } }
    },
  })
}
