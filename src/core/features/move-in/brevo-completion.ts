import { recordActivity } from '@/core/features/auth/activity-record';

export const brevoAttestationVersion = 'brevo-subscribed-incumbent.v1';
export const brevoCompletionKey = 'brevo-import-completed:';

export async function recordBrevoImportCompletion(db: D1Database, fingerprint: string, jobId: string, actorId: string) {
  const source = await db.prepare(`SELECT 1 FROM consent_attestations
    WHERE archive_id = ? AND wording_version = ? AND covered_rows > 0 LIMIT 1`)
    .bind(`csv:${fingerprint}`, brevoAttestationVersion).first();
  if (!source) return;
  await recordActivity(db, {
    key: brevoCompletionKey + fingerprint, action: 'import.completed',
    entityType: 'audience-import', entityId: jobId, actorId,
  });
}
