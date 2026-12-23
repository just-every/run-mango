import type { NativeBatch } from '../agent-door/native-batch'
import { desc, eq, and, sql } from 'drizzle-orm';
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import type { Database } from '@/core/platform/db/client';
import { sha256, stableJson } from '@/core/shared/ids';
import type { campaignRevisions, campaignSteps } from './campaign-schema';
import type { DraftStep } from './draft-composition';

export type AgentSave = {
  batch: NativeBatch;
  segment?: { id: string; revision: string; handoverId: string };
  id: string; operationId: string; agentId: string; agent: string; audienceId?: string;
  /** When a person last saved the draft this save replaces. A request made before that must not replace it later. */
  personSavedAt?: number | null;
};
type Proposal = typeof campaignRevisions.$inferInsert;
type Step = DraftStep | typeof campaignSteps.$inferSelect;

// Compare persisted inputs, before display redaction. Exclude row IDs, clocks,
// computed counts and delivery state. The normalized HTML includes authored links.
function fingerprint(r: Proposal, steps: Step[], pending: string | null) {
  return sha256(stableJson([
    'mango.issue.v1', r.campaignId, r.id, r.name, r.emailSubject, r.subjectTest, r.preheader,
    r.emailBody, r.emailText, r.smsBody, r.senderName, r.fromEmail, r.replyToEmail, r.smsSender,
    r.physicalAddress, r.trackingEnabled, r.preferenceLinkEnabled ?? false, r.utmPolicyJson,
    r.messageCategory, r.draftAudienceId, r.inclusionRuleJson, r.exclusionRulesJson, r.dormancyPolicyJson,
    steps.map(s => [s.channel, s.scheduleMode, s.timezone, new Date(s.scheduledAt).getTime(),
      new Date(s.sendByAt).getTime(), s.whyThisTime]), pending,
  ]));
}

// Existing OPER-007 storage. A duplicate operation must roll back the whole save.
const activity = sqliteTable('lifecycle_audit_entries', {
  id: text('id').primaryKey(), operation: text('operation_key').notNull(),
  entity: text('entity_type').notNull(), campaign: text('entity_id').notNull(),
  action: text('action').notNull(), actor: text('actor_type').notNull(), agent: text('actor_id').notNull(),
  detail: text('detail_json').notNull(), at: integer('occurred_at').notNull(), created: integer('created_at').notNull(),
});

export async function receiptInsert(db: Database, save: AgentSave, revision: Proposal, steps: Step[], pending: string | null, edit = false) {
  const at = revision.updatedAt.getTime();
  const detail = JSON.stringify({ agent: save.agent, for: revision.lastEditorOperatorId, subject: revision.emailSubject, segment: save.segment,
    person_saved_at: save.personSavedAt ?? undefined,
    proposal: { version: 1, revision: revision.id, digest: await fingerprint(revision, steps, pending) } });
  const guard = edit ? sql`WHERE changes() = 1` : sql``;
  return { statement: db.insert(activity).select(sql`
    SELECT ${save.id}, ${'agent-draft:' + save.operationId}, 'campaign', ${revision.campaignId},
      'agent.draft-prepared', 'agent', ${save.agentId}, ${detail}, ${at}, ${at} ${guard}`) };
}

export function receiptQuery(db: Database, revisionId: string) {
  return db.select({ id: activity.id, saved_at: activity.at, detail: activity.detail }).from(activity)
    .where(and(eq(activity.entity, 'campaign'), eq(activity.action, 'agent.draft-prepared'), eq(activity.actor, 'agent'),
      eq(activity.campaign, sql`(SELECT campaign_id FROM campaign_revisions WHERE id=${revisionId})`)))
    .orderBy(desc(activity.at), desc(activity.id)).limit(50);
}

export async function compareReceipts(rows: Awaited<ReturnType<typeof receiptQuery>>, revision: Proposal,
  steps: Step[], pending: string | null) {
  const current = rows.length && revision.state === 'draft' ? await fingerprint(revision, steps, pending) : null;
  return rows.map(({ id, saved_at, detail }) => {
    let status: 'unknown' | 'unchanged' | 'superseded' = 'unknown';
    try {
      const p = JSON.parse(detail)?.proposal;
      if (current && p?.version === 1 && p.revision === revision.id && typeof p.digest === 'string' && /^[a-f0-9]{64}$/.test(p.digest)) {
        status = current === p.digest ? 'unchanged' : 'superseded';
      }
    } catch { /* Unreadable historical evidence stays unknown. */ }
    return { id, saved_at, status };
  });
}
