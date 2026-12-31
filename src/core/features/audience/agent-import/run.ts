import { cancelD1ImportStaging, d1RequestContext, type D1ImportContext } from '@/vendor/base/import-kit/src/d1/index';
import { remaining } from '@/vendor/base/import-kit/src/d1/budget';
import type { ImportJob } from '@/vendor/base/import-kit/src/types';
import type { Platform } from '@/core/shared/platform';
import { recordActivity } from '@/core/features/auth/activity-record';
import { recordSourceImportCompletion } from '../../move-in/brevo-completion';
import { takeBackImport } from '../import-abandon';
import { applyStartRestrictions } from '../import-start';
import { audienceStreamActions, createAudienceStream } from '../import-stream';
import { attestationsApplied } from './answers';
import { storedFiles } from './files';
import { agentStream, answersChanged, onlyIfWritten, open, readAgentPlan, unsettled, type AgentPlan } from './manifest';
import { reviewAgentFiles, type AgentReview } from './review';
import { dropFiles, settleAgentImport, withdrawal } from './settle';
import { contactsToMeet, contactsToRestore, readTogether } from './targets';

export type Caller = {
  standalone: boolean; reviewOrigin: string;
  platform: Platform; principalId: string; agent: { id: string; name: string }; context: D1ImportContext; now: () => number;
  /** The first write of a call: it commits only while the agent may still make it. */
  first: (primary: D1PreparedStatement, rest?: D1PreparedStatement[]) => Promise<unknown>;
};
export type Refused = 'plan_not_found' | 'files_gone' | 'owner_review_required' | 'answers_changed' | 'import_taken_back' | 'another_call' | 'contact_changed' | 'later_import' | 'deletion_pending';
export class AgentImportRefusal extends Error {
  constructor(readonly refused: Refused, message: string, readonly next: string) { super(message); }
}
export type Standing = { state: 'planned' | 'applying' | 'applied' | 'undoing' | 'undone' | 'cancelled'; done: number; total: number };

// One call writes until its share of the request is used, then the next call goes on.
const callTime = 20_000, queriesKept = 220;

const stateOf = (job: Pick<ImportJob, 'state' | 'checkpoint' | 'total'>): Standing => ({
  state: job.state === 'completed' ? 'applied' : job.state === 'undone' || job.state === 'rolled_back' ? 'undone' : ['undoing', 'rolling_back'].includes(job.state) ? 'undoing' : 'applying',
  done: job.checkpoint, total: job.total,
});

export async function standing(caller: Pick<Caller, 'platform' | 'principalId' | 'context'>, plan: AgentPlan): Promise<Standing> {
  const stream = await agentStream(caller.platform.database.$client, caller.principalId, plan.id), settled = plan.manifest.settled?.state;
  const { created, updated } = plan.manifest.review.counts;
  if (!stream) return { state: settled ?? (plan.manifest.startedAt ? 'applying' : 'planned'), done: 0, total: created + updated };
  return takenBack(caller.platform.database.$client, stream.id, stateOf(await audienceStreamActions.read(stream.id, caller.context)));
}

/** While an import is taken back, the people already done are those no longer attributed to it. */
async function takenBack(db: D1Database, streamId: string, now: Standing): Promise<Standing> {
  if (now.state !== 'undoing') return now;
  const left = await db.prepare("SELECT count(*) AS people FROM ik_d1_stream_pages s JOIN ik_provenance p ON p.job_id=s.job_id WHERE s.stream_id=? AND p.reversed=0 AND p.target_kind='contact'").bind(streamId).first<{ people: number }>();
  return { ...now, done: now.done - left!.people, total: now.done };
}

/** Only the rows that change someone. Contacts Mango already holds come first, while the review is
 * seconds old, and within each half the strictest status, as the review orders them. */
function changesOf({ plan }: AgentReview, planId: string) {
  const changing = plan.entries.filter(entry => entry.effects.length);
  const entries = [...changing.filter(entry => entry.effects[0].expectedRevision), ...changing.filter(entry => !entry.effects[0].expectedRevision)];
  return { ...plan, fingerprint: planId, entries, source: { ...plan.source, records: entries.map(entry => entry.source), diagnostics: [] } };
}

const answeredSince = () => new AgentImportRefusal('answers_changed', 'The owner answered after this plan was made, so its counts are out of date.',
  'Call mango.data.import_plan with this plan_id: it reads the same files again with the owner’s answers. Then call mango.data.import_apply.');
/** How an import that was taken back ended, and what the agent does about it. */
export const takenBackWords = ({ settled }: AgentPlan['manifest']): [message: string, next: string] => settled?.withdrawnBy === 'owner'
  ? ['The owner withdrew this import before it started. Nobody was written, and its files are deleted.', 'Ask the owner before you send these files again.']
  : [settled?.withdrawnBy ? 'This import was withdrawn before it started. Nobody was written, and its files are deleted.' : 'This import was taken back. Every opt-out stays.', 'Send the files to mango.data.import_plan again to import them afresh.'];
const takenBackAlready = (manifest: AgentPlan['manifest']) => new AgentImportRefusal('import_taken_back', ...takenBackWords(manifest));

/** Reading the files takes seconds, and the owner or another call may act meanwhile. Every write of a
 * start holds only for the plan as it was read, so the later step wins and nobody is written. */
async function overtaken(caller: Caller, plan: AgentPlan, startedAt: number | undefined) {
  const db = caller.platform.database.$client, now = (await readAgentPlan(db, caller.principalId, plan.id))?.manifest;
  if (!now) return new AgentImportRefusal('plan_not_found', 'Mango no longer holds this plan.', 'Send the files to mango.data.import_plan again.');
  if (now.undoAt || now.settled?.state === 'undone') return takenBackAlready(now);
  if (now.answers?.id !== plan.manifest.answers?.id || now.answers?.at !== plan.manifest.answers?.at) return answeredSince();
  if (now.settled || now.startedAt !== startedAt || await agentStream(db, caller.principalId, plan.id)) return new AgentImportRefusal('another_call', 'Another call is working on this import.', 'Call again in half a minute with the same plan_id and a new idempotency_key.');
  return undefined;
}

async function start(caller: Caller, plan: AgentPlan) {
  const { manifest } = plan, startedAt = caller.now();
  if (caller.standalone && (!manifest.answers?.id || manifest.answers.by !== caller.principalId)) {
    throw new AgentImportRefusal('owner_review_required', 'The owner must review these files in Mango before you can apply them.',
      `Ask the owner to review and save at ${caller.reviewOrigin}/app/audience/import?plan=${plan.id}. Then call mango.data.import_plan with this plan_id and a new idempotency_key.`);
  }
  if (answersChanged(manifest)) throw answeredSince();
  try { return await startAs(caller, plan, startedAt); }
  catch (error) {
    if (error instanceof AgentImportRefusal) throw error;
    const db = caller.platform.database.$client, now = (await readAgentPlan(db, caller.principalId, plan.id))?.manifest.startedAt;
    throw await overtaken(caller, plan, now === startedAt ? startedAt : manifest.startedAt) ?? error;
  }
}

async function startAs(caller: Caller, plan: AgentPlan, startedAt: number) {
  const { platform, context } = caller, db = platform.database.$client, { manifest, id } = plan;
  const files = await storedFiles(db, id, manifest.chunks);
  if (!files) throw new AgentImportRefusal('files_gone', 'Mango no longer holds the files of this plan.', 'Send the same files to mango.data.import_plan again. The owner’s answers for them are kept.');
  const review = await reviewAgentFiles(platform, id, manifest.content, files, manifest.answers, context), changes = changesOf(review, id);
  const contacts = changes.entries.map(entry => ({ id: entry.effects[0].targetId, email: (entry.source.payload as { email?: string }).email ?? '' }));
  await caller.first(db.prepare(`UPDATE agent_import_plans SET plan_json=json_set(plan_json,'$.startedAt',?,'$.review',json(?)) WHERE fingerprint=? AND ${unsettled}
      AND json_extract(plan_json,'$.startedAt') IS ? AND json_extract(plan_json,'$.answers.at') IS ?
      AND json_extract(plan_json,'$.answers.id') IS ?`).bind(startedAt, JSON.stringify(review.review), id, manifest.startedAt ?? null, manifest.answers?.at ?? null, manifest.answers?.id ?? null), [
    onlyIfWritten(db),
    db.prepare("DELETE FROM agent_import_plan_contacts WHERE fingerprint=? AND contact_id<>''").bind(id),
    ...Array.from({ length: Math.ceil(contacts.length / 2000) }, (_, page) => db.prepare("INSERT INTO agent_import_plan_contacts(fingerprint,contact_id,email) SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.email') FROM json_each(?) WHERE true ON CONFLICT DO NOTHING")
      .bind(id, JSON.stringify(contacts.slice(page * 2000, page * 2000 + 2000)))),
    ...attestationsApplied(db, id, review),
  ]);
  plan.manifest.review = review.review;
  // Opt-outs that need no contact, or that another import's contact takes, come before anybody is written.
  await applyStartRestrictions(db, platform.config.contactHashSalt, { ...review.plan, fingerprint: id });
  if (!changes.entries.length) return undefined;
  const { sql, params = [] } = context.authorization.predicate('create', context.destination);
  const mine = { ...context, authorization: { ...context.authorization, predicate: () => ({ sql: `(${sql}) AND EXISTS(SELECT 1 FROM agent_import_plans WHERE fingerprint=? AND ${open} AND json_extract(plan_json,'$.startedAt')=?)`, params: [...params, id, startedAt] }) } };
  // A start cut off half way left a private stage nobody can finish: these rows were read afresh.
  await cancelD1ImportStaging(id, mine);
  await createAudienceStream(changes, mine, id);
  await db.batch(dropFiles(db, id));
  return agentStream(db, caller.principalId, id);
}

const changedMeanwhile = /\b(TARGET_REVISION_CONFLICT|IMPORT_ATOMIC_GUARD|NATIVE_EDIT_CONFLICT)\b/;
function explained(error: unknown, undo: boolean): never {
  const text = error instanceof Error ? error.message : '';
  if (changedMeanwhile.test(text)) throw undo
    ? new AgentImportRefusal('contact_changed', 'Contacts of this import kept changing while it was taken back. What was taken back so far stays so.', 'Call mango.data.import_apply with undo true again in a minute.')
    : new AgentImportRefusal('contact_changed', 'A contact still waiting in this import was added or changed in Mango since it started, so its page was not written. Everything before it is in place.', 'Call mango.data.import_apply with undo true until it is done, then mango.data.import_plan with the same files and mango.data.import_apply again. Every opt-out stays.');
  if (/\bIMPORT_SUPERSEDED\b/.test(text)) throw new AgentImportRefusal('later_import', 'A later import changed the same contacts.', 'Take the later import back first, then this one.');
  if (/\bCONTACT_ERASURE_PENDING\b/.test(text)) throw new AgentImportRefusal('deletion_pending', 'A contact is being deleted, so nothing was changed.', 'Call again in a minute.');
  throw error;
}

/** Repeats one page's step while this call's share lasts. A page is written whole or not at all, and a
 * page that met a contact changed a moment ago is tried once more with that contact read again. */
async function pages(caller: Caller, began: number, streamId: string, step: (context: D1ImportContext) => Promise<ImportJob>, ids: (db: D1ImportContext['storage']['database']) => Promise<string[]>, finished: string[], undo: boolean) {
  const { config } = caller.platform, base = caller.context.storage.targets;
  const context = d1RequestContext({ ...caller.context, batchSize: 100, maxBatches: 1 }), db = context.storage.database;
  const fresh = async () => ({ ...context, storage: { database: db, targets: readTogether(base, config.contactHashSalt, await ids(db)) } });
  let job = await audienceStreamActions.read(streamId, context) as ImportJob, attempt = await fresh(), again = false;
  while (!finished.includes(job.state) && remaining(context) > queriesKept && Date.now() - began < callTime) {
    try { job = await step(attempt); again = false; }
    catch (error) {
      if (again || !(error instanceof Error && changedMeanwhile.test(error.message))) explained(error, undo);
      again = true; attempt = await fresh();
    }
  }
  return stateOf(job);
}

/** Starts the import, or goes on with it. Repeating a call never writes anyone twice. */
export async function applyAgentPlan(caller: Caller, plan: AgentPlan): Promise<Standing> {
  const began = Date.now(), { platform, principalId, context } = caller, db = platform.database.$client;
  const settled = plan.manifest.settled?.state;
  if (settled === 'undone') throw takenBackAlready(plan.manifest);
  if (settled === 'applied') return { ...await standing(caller, plan), state: 'applied' };
  const stream = await agentStream(db, principalId, plan.id) ?? await start(caller, plan);
  if (!stream) {
    // Nothing in the files is new. An import withdrawn at this very moment stays withdrawn.
    await settleAgentImport(db, plan.id, 'applied', caller.now());
    const now = (await readAgentPlan(db, principalId, plan.id))?.manifest;
    if (now && now.settled?.state !== 'applied') throw takenBackAlready(now);
  }
  await recordActivity(db, { key: `import-applied:${plan.id}`, action: 'import.applied', entityType: 'audience-import', entityId: plan.id, actorId: caller.agent.id, actorType: 'agent', detail: { agent: caller.agent.name, counts: plan.manifest.review.counts }, at: caller.now() });
  if (stream) {
    const before = await audienceStreamActions.read(stream.id, context);
    if (before.state === 'undoing' || before.state === 'undone') throw new AgentImportRefusal('import_taken_back', 'This import is being taken back.', 'Go on with mango.data.import_apply and undo true until it is done.');
    // Cut off between the start and the clean-up: the files are not needed any more.
    if (plan.manifest.chunks) await db.batch(dropFiles(db, plan.id));
    const now = await pages(caller, began, stream.id, attempt => audienceStreamActions.resume(stream.id, attempt), reads => contactsToMeet(reads, plan.id, stream.id), ['completed'], false);
    if (now.state !== 'applied') return now;
    await finishAgentImport(db, plan.id, stream.id, caller.agent.id, caller.now());
    return now;
  }
  return { state: 'applied', done: 0, total: 0 };
}

export async function finishAgentImport(db: D1Database, planId: string, streamId: string, agentId: string, now: number) {
  await recordSourceImportCompletion(db, planId, streamId, agentId, 'agent');
  await settleAgentImport(db, planId, 'applied', now);
}

/** Takes the import back, finished or not. Every opt-out and suppression stays. */
export async function undoAgentPlan(caller: Caller, plan: AgentPlan): Promise<Standing> {
  const began = Date.now(), { platform, principalId, context } = caller, db = platform.database.$client, salt = platform.config.contactHashSalt;
  if (plan.manifest.settled?.withdrawnBy) return { state: 'cancelled', done: 0, total: 0 };
  if (plan.manifest.settled?.state === 'undone') return { ...await standing(caller, plan), state: 'undone' };
  await caller.first(db.prepare("UPDATE agent_import_plans SET plan_json=json_set(plan_json,'$.undoAt',COALESCE(json_extract(plan_json,'$.undoAt'),?)) WHERE fingerprint=?").bind(caller.now(), plan.id));
  // From here no start can publish this import, so whether there is one to reverse is settled.
  const stream = await agentStream(db, principalId, plan.id);
  if (!stream) {
    await cancelD1ImportStaging(plan.id, context);
    const applied = Boolean(plan.manifest.settled);
    await settleAgentImport(db, plan.id, 'undone', caller.now(), applied ? undefined : 'agent');
    if (!applied) await recordActivity(db, withdrawal(plan, { actorId: caller.agent.id, actorType: 'agent' }, caller.now()));
    return { state: applied ? 'undone' : 'cancelled', done: 0, total: 0 };
  }
  const now = await pages(caller, began, stream.id, attempt => takeBackImport(db, salt, stream.id, attempt), reads => contactsToRestore(reads, stream.id), ['undone'], true);
  if (now.state !== 'undone') return takenBack(db, stream.id, now);
  await recordActivity(db, { key: `import-undone:${plan.id}`, action: 'import.undone', entityType: 'audience-import', entityId: stream.id, actorId: caller.agent.id, actorType: 'agent', detail: { agent: caller.agent.name }, at: caller.now() });
  await settleAgentImport(db, plan.id, 'undone', caller.now());
  return now;
}
