import {loadAnalyticsPolicy} from '@/core/features/settings/analytics-settings';
import {installationDormancyPolicy} from '@/core/features/audience/dormancy-policy';
import { savedEmailSize } from './saved-email-size';
import type { EmailSizeOptions } from './email-size';
import type { BatchItem } from 'drizzle-orm/batch';
import { getTableColumns, sql, type InferInsertModel, type SQL } from 'drizzle-orm';
import { SQLiteAsyncDialect, type SQLiteTable } from 'drizzle-orm/sqlite-core';
import { z } from 'zod';
import { summarizeAudienceRules } from './audience-summary';
import { normalizeAuthoredContent } from './authoring-content';
import type { Database } from '@/core/platform/db/client';
import { ulid } from '@/core/shared/ids';
import { draftCompositionSchema, type DraftComposition } from './draft-composition';
import { campaigns, campaignRevisions, campaignRevisionLinks, campaignSteps, campaignStateTransitions } from './campaign-schema';
import { parseStructuredRules } from '@/core/features/lifecycle/rules';

// Explicit composition clients keep the complete-create contract. The blank and
// recorded-signal branches deliberately allow the operator to start unfinished.
const completeCompositionSchema = draftCompositionSchema.superRefine((composition, context) => {
  const required = ['name', 'emailSubject', 'emailBody', 'emailText', 'senderName',
    'fromEmail', 'replyToEmail', 'physicalAddress', 'messageCategory',
    'inclusionRuleJson'] as const;
  for (const field of required) {
    if (!composition[field]?.trim()) {
      context.addIssue({ code: 'custom', path: [field], message: 'Required when creating an explicit composition.' });
    }
  }
  if (!composition.steps?.length) {
    context.addIssue({ code: 'custom', path: ['steps'], message: 'An explicit composition requires a saved step.' });
  }
});

export const createDraftSchema = z.union([
  z.object({ mode: z.literal('blank').optional() }).strict()
    .transform(() => ({ mode: 'blank' as const })),
  z.object({ starterSourceId: z.string().min(1) }).strict()
    .transform(value => ({ mode: 'store-signal' as const, ...value })),
  z.object({ composition: completeCompositionSchema }).strict()
    .transform(value => ({ mode: 'composition' as const, ...value })),
]);

const welcomeOperation = 'installer.first-run.welcome-draft';
const sqlite = new SQLiteAsyncDialect();

function prepare(database: D1Database, statement: SQL) {
  const query = sqlite.sqlToQuery(statement);
  return database.prepare(query.sql).bind(...query.params);
}

function guardedInsert<T extends SQLiteTable>(table: T, values: InferInsertModel<T>, guard: SQL) {
  const columns = getTableColumns(table);
  const entries = Object.entries(values);
  const names = entries.map(([key]) => sql.identifier(columns[key].name));
  const parameters = entries.map(([key, value]) => sql`${sql.param(value, columns[key])}`);
  return sql`INSERT INTO ${table} (${sql.join(names, sql`, `)})
    SELECT ${sql.join(parameters, sql`, `)} WHERE ${guard}`;
}

/** A single transaction creates authored content without approving or queuing it. */
/** `alongside` adds statements that must commit in the same batch as the new draft. */
export async function createDraft(database: Database, composition: DraftComposition, actor: string | { installer: string },
  alongside: (draft: {campaignId: string; revisionId: string; createdAt: Date}) => BatchItem<'sqlite'>[] = () => [], sizeOptions: EmailSizeOptions = {}) {
  const parsed = normalizeAuthoredContent({name:'Untitled campaign', emailSubject:'', emailBody:'', emailText:'', senderName:'', fromEmail:'', replyToEmail:'', physicalAddress:'', messageCategory:'newsletter', inclusionRuleJson:JSON.stringify({version:1,operator:'all',predicates:[{sourceType:'contact',field:'emailStatus',comparator:'eq',value:'subscribed'}]}), ...draftCompositionSchema.parse(composition)});
  const now = new Date(), campaignId = ulid(), revisionId = ulid();
  const rules = parseStructuredRules(parsed.inclusionRuleJson!, parsed.exclusionRulesJson ?? '[]');
  if (!rules.ok) throw new Error('Invalid audience rules.');
  const dormancyPolicyJson=JSON.stringify(await installationDormancyPolicy(database.$client));
  const utmPolicyJson=parsed.utmPolicyJson===undefined?JSON.stringify(await loadAnalyticsPolicy(database.$client)):parsed.utmPolicyJson;
  const revision = { utmPolicyJson, dormancyPolicyJson, id:revisionId,campaignId,version:1,state:'draft',name:parsed.name!,emailSubject:parsed.emailSubject!,
    emailBody:parsed.emailBody!,emailText:parsed.emailText!,preheader:parsed.preheader ?? '',smsBody:parsed.smsBody ?? '',
    senderName:parsed.senderName!,fromEmail:parsed.fromEmail!,replyToEmail:parsed.replyToEmail!,smsSender:parsed.smsSender ?? '',
    physicalAddress:parsed.physicalAddress!,messageCategory:parsed.messageCategory!,audienceRule:summarizeAudienceRules(parsed.inclusionRuleJson!, parsed.exclusionRulesJson ?? '[]'),
    inclusionRuleJson:parsed.inclusionRuleJson!,exclusionRulesJson:parsed.exclusionRulesJson ?? '[]',sourceTypesJson:JSON.stringify(rules.sourceTypes),
    authoredExclusionReasonsJson:JSON.stringify(rules.exclusions.map(rule=>rule.reason)),
    trackingEnabled:parsed.trackingEnabled ?? false,createdAt:now,updatedAt:now };
  await savedEmailSize(database, revision, sizeOptions);
  const campaign = {id:campaignId,state:'draft',activeRevisionId:revisionId,createdAt:now,updatedAt:now};
  const operator = typeof actor === 'string';
  const actorId = operator ? actor : actor.installer;
  const transition = {id:ulid(),campaignId,fromState:'draft',toState:'draft',actorType:operator?'operator':'system',
    actorId,reason:operator?'draft-created':'first-run-welcome-draft',occurredAt:now,createdAt:now};
  if (!operator) {
    const inserted = sql`EXISTS (SELECT 1 FROM campaigns WHERE id=${campaignId})`;
    const statements = [
      guardedInsert(campaigns, campaign, sql`NOT EXISTS (SELECT 1 FROM campaigns)
        AND NOT EXISTS (SELECT 1 FROM lifecycle_audit_entries WHERE operation_key=${welcomeOperation})`),
      guardedInsert(campaignRevisions, revision, inserted),
      guardedInsert(campaignStateTransitions, transition, inserted),
      sql`INSERT INTO lifecycle_audit_entries
        (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
        SELECT ${ulid()},${welcomeOperation},'campaign',${campaignId},'campaign.draft.initialized','system',${actorId},'{}',${now.getTime()},${now.getTime()}
        WHERE ${inserted}`,
    ];
    await database.$client.batch(statements.map(statement => prepare(database.$client, statement)));
    return {campaignId,revisionId};
  }
  const statements = [database.insert(campaigns).values(campaign),
    database.insert(campaignRevisions).values(revision),
    database.insert(campaignStateTransitions).values(transition),
    ...(parsed.steps ?? []).map((step,index) => database.insert(campaignSteps).values({id:ulid(),revisionId,sequence:index+1,channel:step.channel,
      timezone:step.timezone,scheduledAt:new Date(step.scheduledAt),sendByAt:new Date(step.sendByAt),whyThisTime:step.whyThisTime,timingOrigin:'operator',createdAt:now,updatedAt:now})),
    ...(parsed.links ?? []).map((link,index) => database.insert(campaignRevisionLinks).values({id:ulid(),revisionId,sequence:index+1,...link,createdAt:now,updatedAt:now})),
    ...alongside({campaignId,revisionId,createdAt:now}),
  ];
  await database.batch(statements as [typeof statements[0], ...typeof statements]);
  return {campaignId,revisionId};
}
