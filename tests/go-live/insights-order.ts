import { expect } from '@playwright/test';
import { agentInstallation } from '../campaign-results/agent-installation.mjs';
import type { providerEdge } from './edge';
import type { eventSigner } from './sendgrid-events';

export function insight(campaignId: string, metric: 'accepted' | 'delivered', at: number) {
  return { id: `${campaignId}:${metric}:sendgrid`, campaignId, metric, source: 'sendgrid', value: 1, observedAt: new Date(at).toISOString() };
}

// Exercise the built Worker on a separate store so the signed callback,
// counts and archive in the live journey retain their original evidence.
export async function checkInsightsOrder(edge: Awaited<ReturnType<typeof providerEdge>>, signer: ReturnType<typeof eventSigner>) {
  const site = await agentInstallation(edge, signer, { ownerOnly: true });
  try {
    const db = await site.database('DB');
    const boundary = Date.parse('2026-12-21T12:01:05.000Z');
    for (const [campaign, accepted, delivered] of [
      ['crossed', boundary - 1, boundary],
      ['tied', boundary - 1000, boundary - 1000],
      ['rounded', boundary + 1001, boundary + 1000],
    ] as const) {
      await db.prepare(`INSERT INTO recipient_steps
        (id,campaign_id,revision_id,step_id,contact_id,contact_identity_key,channel,destination,idempotency_key,
         transport_disposition,attempt_count,send_by_at,provider,provider_message_id,provider_accepted_at,
         handed_off_at,delivered_at,created_at,updated_at)
        VALUES(?1,?1,?1,?1,?1,?1,'email','reader@example.test',?1,'delivered',1,?2,'sendgrid',?1,?3,?4,?5,?6,?7)`)
        .bind(campaign, boundary + 3600000, accepted, Math.max(accepted, delivered), delivered, boundary - 60000, boundary + 2000).run();
      await db.prepare(`INSERT INTO delivery_facts(id,identity_key,recipient_step_id,provider,provider_message_id,
        kind,provider_occurred_at,payload_digest,detail_json,created_at)
        VALUES(?,?,?,'sendgrid',?,'delivered',?,'synthetic','{}',?)`)
        .bind(campaign, campaign, campaign, campaign, delivered, boundary + 2000).run();
    }
    expect((await site.api('/api/insights')).results).toEqual([
      insight('rounded', 'accepted', boundary + 1001), insight('rounded', 'delivered', boundary + 1000),
      insight('crossed', 'delivered', boundary), insight('crossed', 'accepted', boundary - 1),
      insight('tied', 'accepted', boundary - 1000), insight('tied', 'delivered', boundary - 1000),
    ]);
  } finally { await site.close(); }
}
