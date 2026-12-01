import { effectiveRole } from '@/core/features/auth/product-roles';
import { senderWriteAuthority, senderWriteGuard } from '@/core/features/settings/sender-authority';
import type { Platform } from '@/core/shared/platform';
import { ulid } from '@/core/shared/ids';
import { propertyDefinitions } from './properties/read';
import { defaultPreferenceOptions, preferenceOptions, type PreferenceOptions } from './preference-options';

export async function loadPreferenceSettings(db: D1Database) {
  const saved = await db.prepare('SELECT options_json, revision FROM subscriber_preference_settings WHERE id=1')
    .first<{options_json: string; revision: string}>();
  return saved
    ? { options: preferenceOptions.parse(JSON.parse(saved.options_json)), revision: saved.revision }
    : { options: defaultPreferenceOptions, revision: '' };
}

export async function preferenceTextFields(db: D1Database) {
  return (await propertyDefinitions(db)).filter(field => field.type === 'text');
}

export async function savePreferenceSettings(platform: Platform, request: Request, operatorId: string, options: PreferenceOptions) {
  const db = platform.database.$client;
  const authority = await senderWriteAuthority(platform, request, operatorId);
  const now = Date.now(), revision = ulid(now), encoded = JSON.stringify(options);
  const [saved] = await db.batch([
    db.prepare(`INSERT INTO subscriber_preference_settings(id, options_json, revision, updated_by, updated_at)
      SELECT 1, ?, ?, ?, ? WHERE ${senderWriteGuard} AND EXISTS (
        SELECT 1 FROM oa_operators n JOIN operators p ON p.id=n.id
        LEFT JOIN operator_product_roles r ON r.operator_id=n.id
        WHERE n.id=? AND n.status='active' AND ${effectiveRole} IN ('owner','admin')
      ) AND NOT EXISTS (SELECT 1 FROM json_each(?) f WHERE NOT EXISTS (
        SELECT 1 FROM contact_property_definitions d WHERE d.key=f.value AND d.type='text'))
      ON CONFLICT(id) DO UPDATE SET options_json=excluded.options_json, revision=excluded.revision,
        updated_by=excluded.updated_by, updated_at=excluded.updated_at RETURNING id`)
      .bind(encoded, revision, operatorId, now, authority.sessionId, authority.operatorId, authority.version, now, operatorId, JSON.stringify(options.textFields)),
    db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
      SELECT ?,?,'signup-form','newsletter','subscriber-preferences.settings-changed','operator',?,?,?,?
      WHERE EXISTS (SELECT 1 FROM subscriber_preference_settings WHERE revision=?)`)
      .bind(revision, revision, operatorId, encoded, now, now, revision),
  ]);
  return saved.results.length > 0;
}
