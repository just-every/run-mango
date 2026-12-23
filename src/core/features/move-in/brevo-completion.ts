import { recordActivity } from '@/core/features/auth/activity-record';

// Exports that carry consent but no engagement history, by attestation wording version.
export const brevoAttestationVersion = 'brevo-subscribed-incumbent.v1';
export const brevoCompletionKey = 'brevo-import-completed:';
export const mailchimpAttestationVersion = 'mailchimp-subscribed-incumbent.v1';
export const mailchimpCompletionKey = 'mailchimp-import-completed:';
export const kitAttestationVersion = 'kit-incumbent.v1';
export const kitCompletionKey = 'kit-import-completed:';
const completions = [[brevoAttestationVersion, brevoCompletionKey], [mailchimpAttestationVersion, mailchimpCompletionKey], [kitAttestationVersion, kitCompletionKey]];

export async function recordSourceImportCompletion(db: D1Database, fingerprint: string, jobId: string, actorId: string) {
  const { results } = await db.prepare(`SELECT DISTINCT wording_version AS version FROM consent_attestations
    WHERE archive_id = ? AND covered_rows > 0`).bind(`csv:${fingerprint}`).all<{ version: string }>();
  for (const [version, key] of completions) if (results.some(row => row.version === version)) await recordActivity(db, {
    key: key + fingerprint, action: 'import.completed',
    entityType: 'audience-import', entityId: jobId, actorId,
  });
}
