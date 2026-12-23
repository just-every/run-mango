import { cancelD1ImportStaging } from '@/vendor/base/import-kit/src/d1/index';
import type { Platform } from '@/core/shared/platform';
import { activityStatement, type ActivityRecord } from '@/core/features/auth/activity-record';
import { createAudienceImportTarget } from '../import-target';
import { audienceImports, onlyIfWritten, unsettled, type AgentPlan } from './manifest';

/** What the agent sent, gone. An import that has started holds everything it still needs itself. */
export const dropFiles = (db: D1Database, planId: string) => [
  db.prepare('DELETE FROM agent_import_plan_chunks WHERE fingerprint=?').bind(planId),
  db.prepare("UPDATE agent_import_plans SET plan_json=json_remove(plan_json,'$.chunks') WHERE fingerprint=?").bind(planId),
];

/** One line however often it is asked for, naming who withdrew the import first. */
export const withdrawal = (plan: AgentPlan, actor: Pick<ActivityRecord, 'actorId' | 'actorType'>, at: number): ActivityRecord => ({
  key: `import-withdrawn:${plan.id}`, action: 'import.withdrawn', entityType: 'audience-import', entityId: plan.id, ...actor, detail: { agent: plan.manifest.agent.name }, at,
});

/** The owner takes a prepared import back before it wrote anybody, whole or not at all: a start that
 * published its import first aborts this batch, and no start can publish one after it. guard aborts it
 * too unless the owner's session still stands. */
export async function withdrawAgentPlan(platform: Platform, plan: AgentPlan, ownerId: string, guard: D1PreparedStatement, now = Date.now()) {
  const db = platform.database.$client;
  await db.batch([guard,
    db.prepare(`UPDATE agent_import_plans SET plan_json=json_set(plan_json,'$.undoAt',?,'$.settled',json(?)) WHERE fingerprint=? AND ${unsettled}`)
      .bind(now, JSON.stringify({ state: 'undone', at: now, withdrawnBy: 'owner' }), plan.id),
    onlyIfWritten(db),
    ...dropFiles(db, plan.id),
    db.prepare('DELETE FROM agent_import_plan_contacts WHERE fingerprint=?').bind(plan.id),
    activityStatement(db, withdrawal(plan, { actorId: ownerId }, now)),
  ]);
  await dropStage(platform, plan.id, ownerId);
}

/** What a start that was cut off had laid ready. */
const dropStage = (platform: Platform, planId: string, principalId: string) => cancelD1ImportStaging(planId, { ...audienceImports,
  storage: { database: platform.database.$client, targets: createAudienceImportTarget(platform.config.contactHashSalt) }, authorization: { principalId, predicate: () => ({ sql: '1', params: [] }) } });

/** The import is finished, or taken back: only its counts and the owner's answers stay. */
export async function settleAgentImport(db: D1Database, planId: string, state: 'applied' | 'undone', now = Date.now(), withdrawnBy?: 'agent') {
  await db.batch([
    // An undo that began meanwhile says how it ends.
    db.prepare(`UPDATE agent_import_plans SET plan_json=json_set(plan_json,'$.settled',json(?1)) WHERE fingerprint=?2
      AND json_extract(plan_json,'$.settled.state') IS NOT ?3 AND (?3='undone' OR json_extract(plan_json,'$.undoAt') IS NULL)`).bind(JSON.stringify({ state, at: now, withdrawnBy }), planId, state),
    ...dropFiles(db, planId),
    db.prepare('DELETE FROM agent_import_plan_contacts WHERE fingerprint=?').bind(planId),
  ]);
}

const keepUnapplied = 7 * 86_400_000;
/** A plan nobody applied keeps its counts and answers, and loses its files after a week. So does one
 * whose start was cut off and never repeated, with what that start had laid ready. */
export async function expireAgentPlans(platform: Platform, now: number) {
  const db = platform.database.$client;
  const { results } = await db.prepare(`SELECT fingerprint AS id,principal_id FROM agent_import_plans WHERE json_extract(plan_json,'$.chunks') IS NOT NULL
    AND max(json_extract(plan_json,'$.plannedAt'),COALESCE(json_extract(plan_json,'$.startedAt'),0))<? LIMIT 20`).bind(now - keepUnapplied).all<{ id: string; principal_id: string }>();
  for (const { id, principal_id } of results) {
    await dropStage(platform, id, principal_id);
    // An import under way still needs to know whom it meets, and no file.
    await db.batch([...dropFiles(db, id), db.prepare("DELETE FROM agent_import_plan_contacts WHERE fingerprint=?1 AND NOT EXISTS(SELECT 1 FROM ik_d1_streams WHERE destination='mango' AND operation_key=?1)").bind(id)]);
  }
}
