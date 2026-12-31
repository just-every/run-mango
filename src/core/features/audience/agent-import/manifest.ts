import type { AttestationInput } from '../../move-in/incumbent-policy';
import type { ListedGroup } from '../listed-elsewhere';

/** What the import kit binds every audience import to, an agent's like the owner's own. */
export const audienceImports = { destination: 'mango', namespace: 'mango-audience-v1', mappingVersion: 'mango-audience-v1' };

export type RowNumbers = Array<{ file: string; rows: number[] }>;
export type Reasons = { total: number; items: Array<{ reason: string; total: number; rows: RowNumbers }> };
export type Counts = Record<'rows' | 'created' | 'updated' | 'unchanged' | 'duplicates' | 'rejected' | 'subscribed' | 'not_subscribed' | 'unsubscribed' | 'suppressed', number>;
/** People in one file whose subscription rests on the owner's word. undated have no time of their own in the file, waiting get nothing as the answers stand. */
export type ConsentGroup = { sourceKey: string; sourceName: string; file: string; people: number; accepted: boolean; reason?: string; undated?: number; waiting?: number };
export type Review = {
  counts: Counts; groups: ConsentGroup[]; rejected: Reasons; notes: Reasons;
  evidenceKinds?: Record<string, number>;
  /** The saved answers used to compute these counts, even if the owner edits them during planning. */
  answerId?: string;
  /** People who get mail now and would not after this import, though they did not opt out. */ stopsMail?: number;
  /** Who left and is subscribed in these files, by what the files show (listed-elsewhere). */ listed?: Record<ListedGroup, number>;
  tags: { total: number; items: Array<{ tag: string; people: number }> };
  columns: Array<{ file: string; columns: string[]; used: Record<string, string> }>;
  /** Exports in which Mango read no status for anybody: whoever left there would only arrive as not subscribed. */ statusUnread?: string[];
};
export type OwnerAnswers = { consent: Record<string, string>; attestations: AttestationInput[]; by: string; at: number; id?: string };
/** An import an agent sent through the agent door, in agent_import_plans. Its files wait in
 * agent_import_plan_chunks only until the import has started; this record of counts and answers is
 * what stays, and it names nobody. */
export type Manifest = {
  content: string; attempt: number;
  files: Array<{ name: string; preset: string }>;
  agent: { id: string; name: string };
  standalone?: boolean;
  plannedAt: number; review: Review;
  chunks?: number; answers?: OwnerAnswers; startedAt?: number; undoAt?: number;
  /** withdrawnBy: taken back before it wrote anybody, and by whom. */
  settled?: { state: 'applied' | 'undone'; at: number; withdrawnBy?: 'owner' | 'agent' };
};
export type AgentPlan = { id: string; manifest: Manifest };

export const answersChanged = ({ answers, review, plannedAt }: Manifest) =>
  Boolean(answers && (answers.id ? answers.id !== review.answerId : answers.at > plannedAt));

type Row = { fingerprint: string; plan_json: string };
const plan = (row: Row): AgentPlan => ({ id: row.fingerprint, manifest: JSON.parse(row.plan_json) });
const owned = 'FROM agent_import_plans WHERE principal_id=?';

/** Every attempt to import the same files shares this prefix; the last one counts. */
export const contentKey = (content: string, attempt: number | '') => `${content}:${attempt}`;

export async function readAgentPlan(db: D1Database, principalId: string, id: string) {
  const row = await db.prepare(`SELECT fingerprint,plan_json ${owned} AND fingerprint=?`).bind(principalId, id).first<Row>();
  return row ? plan(row) : undefined;
}

export async function latestAttempt(db: D1Database, principalId: string, content: string) {
  const row = await db.prepare(`SELECT fingerprint,plan_json ${owned} AND source_digest GLOB ? ORDER BY json_extract(plan_json,'$.attempt') DESC LIMIT 1`)
    .bind(principalId, contentKey(content, '') + '*').first<Row>();
  return row ? plan(row) : undefined;
}

export async function listAgentPlans(db: D1Database, principalId: string, limit = 20) {
  return (await db.prepare(`SELECT fingerprint,plan_json ${owned} ORDER BY created_at DESC,rowid DESC LIMIT ?`).bind(principalId, limit).all<Row>()).results.map(plan);
}

/** SQL on agent_import_plans: a plan nobody has applied to the end or begun to take back. */
export const open = "json_extract(plan_json,'$.settled') IS NULL AND json_extract(plan_json,'$.undoAt') IS NULL";
/** And whose import is not under way either. */
export const unsettled = `${open} AND NOT EXISTS(SELECT 1 FROM ik_d1_streams s WHERE s.destination='mango' AND s.operation_key=agent_import_plans.fingerprint)`;
/** Straight after a conditional write: aborts the batch when that write met another state. */
export const onlyIfWritten = (db: D1Database) => db.prepare("SELECT json_extract('[]','$[mango_import_moved_on') WHERE changes()=0");

/** Where the import a plan became stands: the import kit's own record. */
export async function agentStream(db: Pick<D1Database, 'prepare'>, principalId: string, planId: string) {
  return db.prepare("SELECT id FROM ik_d1_streams WHERE destination='mango' AND principal_id=? AND operation_key=?").bind(principalId, planId).first<{ id: string }>();
}

const cell = (value: unknown) => String(value).replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
const numbers = (rows: RowNumbers) => rows.map(item => `${item.file}: ${item.rows.join(', ')}`).join('; ');
/** The owner's downloadable report of an import whose files are gone. */
export function agentImportReport({ manifest }: AgentPlan) {
  const { review } = manifest;
  return ['# Import reconciliation', '', `Prepared by the agent ${cell(manifest.agent.name)}. Its files were deleted when the import started.`, 'No campaign or flow was scheduled or activated.', '',
    '| Count | People or rows |', '| --- | ---: |', ...Object.entries(review.counts).map(([name, total]) => `| ${name.replaceAll('_', ' ')} | ${total} |`), '',
    '## Consent', '', ...review.groups.map(group => `${group.sourceName}: ${group.accepted ? 'attested by the owner' : group.reason ?? 'not attested'} (${group.people} people)`), '',
    ...Object.entries(review.evidenceKinds ?? {}).map(([kind, count]) => `${kind}: ${count}`), '',
    '## Rows and reasons', '', '| Reason | Rows | First rows |', '| --- | ---: | --- |',
    ...[...review.rejected.items, ...review.notes.items].map(item => `| ${cell(item.reason)} | ${item.total} | ${cell(numbers(item.rows))} |`)].join('\n') + '\n';
}
