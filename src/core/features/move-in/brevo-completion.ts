import { recordActivity } from '@/core/features/auth/activity-record';

/** Exports that carry consent but no engagement history, by attestation wording version: the key under which the end of such an import is recorded. */
export const importCompletionKeys: Record<string, string> = {
  'brevo-subscribed-incumbent.v1': 'brevo-import-completed:',
  'mailchimp-subscribed-incumbent.v1': 'mailchimp-import-completed:',
  'kit-incumbent.v1': 'kit-import-completed:',
  'beehiiv-incumbent.v1': 'beehiiv-import-completed:',
  'omnisend-incumbent.v1': 'omnisend-import-completed:',
  'customerio-incumbent.v1': 'customerio-import-completed:',
  'activecampaign-incumbent.v1': 'activecampaign-import-completed:',
};

export async function recordSourceImportCompletion(db: D1Database, fingerprint: string, jobId: string, actorId: string, actorType: 'operator' | 'agent' = 'operator') {
  const { results } = await db.prepare(`SELECT DISTINCT wording_version AS version FROM consent_attestations
    WHERE archive_id = ? AND covered_rows > 0`).bind(`csv:${fingerprint}`).all<{ version: string }>();
  for (const [version, key] of Object.entries(importCompletionKeys)) if (results.some(row => row.version === version)) await recordActivity(db, {
    key: key + fingerprint, action: 'import.completed',
    entityType: 'audience-import', entityId: jobId, actorId, actorType,
  });
}
