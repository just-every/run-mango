import { cancelD1ImportStaging } from '@/vendor/base/import-kit/src/d1/index';
import type { Platform } from '@/core/shared/platform';
import { createAudienceImportTarget } from '../import-target';
import { agentPlanFormat, audienceImports } from './manifest';

const isPlan = `fingerprint=? AND json_extract(plan_json,'$.format')='${agentPlanFormat}'`;

/** What the agent sent, gone. An import that has started holds everything it still needs itself. */
export const dropFiles = (db: D1Database, planId: string) => [
  db.prepare('DELETE FROM audience_import_plan_chunks WHERE fingerprint=?').bind(planId),
  db.prepare(`UPDATE audience_import_plans SET plan_json=json_remove(plan_json,'$.chunks') WHERE ${isPlan}`).bind(planId),
];

/** The import is finished, or taken back: only its counts and the owner's answers stay. */
export async function settleAgentImport(db: D1Database, planId: string, state: 'applied' | 'undone', now = Date.now()) {
  await db.batch([
    // An undo that began meanwhile says how it ends.
    db.prepare(`UPDATE audience_import_plans SET plan_json=json_set(plan_json,'$.settled',json(?1)) WHERE fingerprint=?2 AND json_extract(plan_json,'$.format')='${agentPlanFormat}'
      AND json_extract(plan_json,'$.settled.state') IS NOT ?3 AND (?3='undone' OR json_extract(plan_json,'$.undoAt') IS NULL)`).bind(JSON.stringify({ state, at: now }), planId, state),
    ...dropFiles(db, planId),
    db.prepare('DELETE FROM audience_import_plan_contacts WHERE fingerprint=?').bind(planId),
  ]);
}

const keepUnapplied = 7 * 86_400_000;
/** A plan nobody applied keeps its counts and answers, and loses its files after a week. So does one
 * whose start was cut off and never repeated, with what that start had laid ready. */
export async function expireAgentPlans(platform: Platform, now: number) {
  const db = platform.database.$client;
  const { results } = await db.prepare(`SELECT fingerprint AS id,principal_id FROM audience_import_plans WHERE json_extract(plan_json,'$.format')=? AND json_extract(plan_json,'$.chunks') IS NOT NULL
    AND max(json_extract(plan_json,'$.plannedAt'),COALESCE(json_extract(plan_json,'$.startedAt'),0))<? LIMIT 20`).bind(agentPlanFormat, now - keepUnapplied).all<{ id: string; principal_id: string }>();
  for (const { id, principal_id } of results) {
    await cancelD1ImportStaging(id, { ...audienceImports, storage: { database: db, targets: createAudienceImportTarget(platform.config.contactHashSalt) }, authorization: { principalId: principal_id, predicate: () => ({ sql: '1', params: [] }) } });
    // An import under way still needs to know whom it meets, and no file.
    await db.batch([...dropFiles(db, id), db.prepare("DELETE FROM audience_import_plan_contacts WHERE fingerprint=?1 AND NOT EXISTS(SELECT 1 FROM ik_d1_streams WHERE destination='mango' AND operation_key=?1)").bind(id)]);
  }
}
