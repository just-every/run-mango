import type { EmailSizeOptions } from './email-size';
import {sql,eq,and} from 'drizzle-orm';
import type {Database} from '@/core/platform/db/client';
import {createDraft} from './create-draft';
import {campaigns,campaignRevisions,campaignRevisionLinks,campaignStateTransitions,campaignSteps} from './campaign-schema';
import type {DraftComposition} from './draft-composition';

/** Ownership is decided in the same transaction as the editable copy, against
 * the durable dispatch-start record used by replacement approval. */
export async function editSchedule(database:Database,campaignId:string,composition:DraftComposition,operatorId:string,sizeOptions:EmailSizeOptions={},expectedRevisionId?:string) {
  const created=await createDraft(database,composition,operatorId,({campaignId:temporary,revisionId})=>{
    const discarded = sql`EXISTS(SELECT 1 FROM campaign_revisions WHERE id=${revisionId} AND campaign_id=${temporary})`;
    return [
    database.update(campaignRevisions).set({dormancyPolicyJson:sql`(SELECT r.dormancy_policy_json FROM campaigns c JOIN campaign_revisions r ON r.id=c.active_revision_id WHERE c.id=${campaignId})`,campaignId,version:sql`(SELECT COALESCE(MAX(version),0)+1 FROM campaign_revisions WHERE campaign_id=${campaignId})`})
      .where(and(eq(campaignRevisions.id,revisionId),sql`EXISTS(SELECT 1 FROM campaigns c WHERE c.id=${campaignId} AND c.state='scheduled'
        ${expectedRevisionId ? sql`AND c.active_revision_id=${expectedRevisionId}` : sql.empty()}
        AND NOT EXISTS(SELECT 1 FROM step_dispatches d WHERE d.revision_id=c.active_revision_id AND d.started_at IS NOT NULL))`)),
    database.update(campaignStateTransitions).set({campaignId,reason:'scheduled-edit-created'})
      .where(and(eq(campaignStateTransitions.campaignId,temporary),sql`EXISTS(SELECT 1 FROM campaign_revisions WHERE id=${revisionId} AND campaign_id=${campaignId})`)),
    database.delete(campaigns).where(and(eq(campaigns.id,temporary),sql`EXISTS(SELECT 1 FROM campaign_revisions WHERE id=${revisionId} AND campaign_id=${campaignId})`)),
    // Calendar moves target an exact approved revision. If approval or dispatch
    // won the race, discard the temporary draft in the same batch.
    ...(expectedRevisionId ? [
      database.delete(campaignSteps).where(and(eq(campaignSteps.revisionId,revisionId),discarded)),
      database.delete(campaignRevisionLinks).where(and(eq(campaignRevisionLinks.revisionId,revisionId),discarded)),
      database.delete(campaignStateTransitions).where(and(eq(campaignStateTransitions.campaignId,temporary),discarded)),
      database.delete(campaigns).where(and(eq(campaigns.id,temporary),discarded)),
      database.delete(campaignRevisions).where(and(eq(campaignRevisions.id,revisionId),eq(campaignRevisions.campaignId,temporary))),
    ] : []),
    ];
  },sizeOptions);
  const owner=await database.$client.prepare('SELECT campaign_id FROM campaign_revisions WHERE id=?').bind(created.revisionId).first<{campaign_id:string}>();
  if (!owner) return {kind:'stale' as const};
  return {...created,campaignId:owner.campaign_id,kind:owner.campaign_id===campaignId?'replacement' as const:'fork' as const};
}
