import { sha256, stableJson } from '@/core/shared/ids';
import { fileChunks, storedFiles } from './files';
import type { ImportFile } from '../import-types';
import { agentStream, contentKey, latestAttempt, onlyIfWritten, readAgentPlan, unsettled, type AgentPlan, type Manifest } from './manifest';
import { reviewAgentFiles, type AgentReview } from './review';
import { AgentImportRefusal, type Caller } from './run';

/** Everyone the files name, so a person's deletion finds the plan while it waits. */
function namedPeople(rows: AgentReview['rows']) {
  return [...new Set(rows.flatMap(row => [row.email, row.phone, ...(row.ledger?.identities ?? []).map(identity => identity.destination)]).filter(Boolean))];
}

/** False when the import went on, or was taken back, while the files were read: then nothing is kept. */
async function save(caller: Caller, id: string, manifest: Manifest, chunks: string[], people: string[]) {
  const db = caller.platform.database.$client, pages = Math.ceil(people.length / 2000);
  const kept = caller.first(db.prepare(`INSERT INTO agent_import_plans(fingerprint,principal_id,plan_json,source_digest,created_at) VALUES(?,?,?,?,?)
    ON CONFLICT(fingerprint) DO UPDATE SET plan_json=json_set(json_remove(plan_json,'$.startedAt'),
      '$.plannedAt',?,'$.review',json(?),'$.chunks',?,'$.agent',json(?)) WHERE ${unsettled}`)
    .bind(id, caller.principalId, JSON.stringify(manifest), contentKey(manifest.content, manifest.attempt), manifest.plannedAt,
      // The owner may answer while the files are read: their answers are never written over from here.
      // A start that published nothing gives way to the newer reading.
      // Replace the whole review so an evidence count that fell to zero disappears.
      manifest.plannedAt, JSON.stringify(manifest.review), chunks.length, JSON.stringify(manifest.agent)), [
    onlyIfWritten(db),
    db.prepare('DELETE FROM agent_import_plan_chunks WHERE fingerprint=?').bind(id),
    db.prepare('DELETE FROM agent_import_plan_contacts WHERE fingerprint=?').bind(id),
    ...chunks.map((chunk, ordinal) => db.prepare('INSERT INTO agent_import_plan_chunks(fingerprint,ordinal,content) VALUES(?,?,?)').bind(id, ordinal, chunk)),
    ...Array.from({ length: pages }, (_, page) => db.prepare("INSERT INTO agent_import_plan_contacts(fingerprint,contact_id,email) SELECT ?,'',value FROM json_each(?) WHERE true ON CONFLICT DO NOTHING")
      .bind(id, JSON.stringify(people.slice(page * 2000, page * 2000 + 2000)))),
  ]);
  try { await kept; return true; }
  catch (error) {
    if (await db.prepare(`SELECT 1 FROM agent_import_plans WHERE fingerprint=? AND NOT (${unsettled})`).bind(id).first()) return false;
    throw error;
  }
}

async function prepare(caller: Caller, content: string, files: ImportFile[], prior: AgentPlan | undefined, attempt: number): Promise<AgentPlan> {
  const id = await sha256(`${content}:${attempt}`), plannedAt = caller.now();
  const answers = prior?.manifest.settled?.withdrawnBy || caller.standalone && prior?.id !== id ? undefined : prior?.manifest.answers;
  const { review, rows } = await reviewAgentFiles(caller.platform, id, content, files, answers, caller.context), chunks = fileChunks(files);
  const manifest: Manifest = { content, attempt, files: files.map(({ name, preset }) => ({ name, preset })), agent: caller.agent, plannedAt, review, chunks: chunks.length, ...(answers ? { answers } : {}), ...(caller.standalone ? { standalone: true } : {}) };
  if (await save(caller, id, manifest, chunks, namedPeople(rows))) return { id, manifest };
  return (await readAgentPlan(caller.platform.database.$client, caller.principalId, id))!;
}

/** Reads files and keeps them for the apply. The same files are the same plan until that plan is
 * applied or taken back; answers the owner gave after an import make the same files a new one. */
export async function planAgentFiles(caller: Caller, files: ImportFile[]) {
  const content = await sha256(stableJson({ owner: caller.principalId, ...(caller.standalone ? { worker: caller.agent.id } : {}), files: await Promise.all(files.map(async ({ csv, ...file }) => ({ ...file, sha256: await sha256(csv) }))) }));
  const prior = await latestAttempt(caller.platform.database.$client, caller.principalId, content);
  if (!prior) return prepare(caller, content, files, undefined, 1);
  const { settled, startedAt, answers, attempt } = prior.manifest;
  if (settled ? settled.state === 'undone' || (answers?.at ?? 0) > startedAt! : false) return prepare(caller, content, files, prior, attempt + 1);
  // Under way or applied: there is nothing to plan.
  if (settled || await agentStream(caller.platform.database.$client, caller.principalId, prior.id)) return prior;
  return prepare(caller, content, files, prior, prior.manifest.undoAt ? attempt + 1 : attempt);
}

/** Reads the files of a waiting plan again, with the owner's answers as they are now. */
export async function planAgain(caller: Caller, plan: AgentPlan) {
  if (plan.manifest.settled || plan.manifest.undoAt || await agentStream(caller.platform.database.$client, caller.principalId, plan.id)) return plan;
  const files = await storedFiles(caller.platform.database.$client, plan.id, plan.manifest.chunks);
  if (!files) throw new AgentImportRefusal('files_gone', 'Mango no longer holds the files of this plan.', 'Send the same files to mango.data.import_plan again. The owner’s answers for them are kept.');
  return prepare(caller, plan.manifest.content, files, plan, plan.manifest.attempt);
}
