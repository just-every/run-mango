import type { Platform } from '@/core/shared/platform'
import type { LifecycleRepository } from '../lifecycle/repository'
import type { CampaignRevisionSnapshot } from '../lifecycle/types'
import type { IssueCommitment } from '../lifecycle/issue-commitment'
import { marketingFrequencyWindowMs } from '../lifecycle/policies'
import { digestJson } from '../lifecycle/digest'
import { admitted, installationValues } from '../lifecycle/schedule-authority'
import { latestWelcome, sameManager, validNodes } from './welcome-authority'
import { lifetime, type checkWelcome, type WelcomePlan } from './welcome-plan'

// No intermediate editable campaign is published. The checked bytes, native
// approval and the flow-to-revision association all commit or all roll back.
function stageNode(db: D1Database, snapshot: CampaignRevisionSnapshot, ends: number) {
  const {revision:r,steps:[step]} = snapshot, at = +r.updatedAt
  return [
    db.prepare(`INSERT INTO campaigns(id,state,active_revision_id,created_at,updated_at)
      VALUES(?,'draft',?,?,?)`).bind(r.campaignId,r.id,at,at),
    db.prepare(`INSERT INTO campaign_revisions(id,campaign_id,version,state,name,email_subject,email_body,email_text,
      preheader,sms_body,sender_name,from_email,reply_to_email,physical_address,message_category,
      audience_rule,inclusion_rule_json,dormancy_policy_json,utm_policy_json,tracking_enabled,created_at,updated_at)
      VALUES(?,?,1,'draft',?,?,?,?,?,'',?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(r.id,r.campaignId,r.name,r.emailSubject,r.emailBody,r.emailText,r.preheader,r.senderName,
        r.fromEmail,r.replyToEmail,r.physicalAddress,r.messageCategory,r.audienceRule,r.inclusionRuleJson,
        r.dormancyPolicyJson,r.utmPolicyJson,Number(r.trackingEnabled),at,at),
    db.prepare(`INSERT INTO campaign_steps(id,revision_id,sequence,channel,timezone,scheduled_at,send_by_at,
      dispatch_until,why_this_time,created_at,updated_at) VALUES(?,?,1,'email','UTC',?,?,?,?,?,?)`)
      .bind(step.id,r.id,at,+step.sendByAt,ends,step.whyThisTime,at,at),
    ...snapshot.links.map(link => db.prepare(`INSERT INTO campaign_revision_links
      (id,revision_id,sequence,label,destination_url,created_at,updated_at) VALUES(?,?,?,?,?,?,?)`)
      .bind(link.id,r.id,link.sequence,link.label,link.destinationUrl,at,at)),
  ]
}

/** Stages every message of a flow into the activating batch, approved under the
 * same guard as an issue. The run row must be the first statement. */
export async function stageMessages(platform: Platform, repository: LifecycleRepository,
  plan: Pick<WelcomePlan,'digest'|'opens'|'review'>, nodes: Awaited<ReturnType<typeof checkWelcome>>,
  agent: IssueCommitment, sponsor: string, batch: D1PreparedStatement[], sourceGeneration: number, now: number, ends: number,
  flow: { runs: 'welcome_runs' | 'customer_flow_runs'; nodes: string; hours: string }) {
  const db = platform.database.$client, id = plan.review.revision_id
  for (const [index,node] of nodes.entries()) {
    const {snapshot,lease,reconciliation,delay} = node, revision = snapshot.revision
    batch.push(...stageNode(db,snapshot,ends))
    const approved = await repository.approve({
      snapshot, senderLease:lease, sourceGeneration, openTracking:plan.opens,
      revisionDigest:await digestJson([plan.digest,revision,snapshot.steps,snapshot.links]),
      operatorId:sponsor, agent, welcome:{flowId:id,runs:flow.runs,batch},
      idempotencyKey:`welcome:${agent.executionId}:${revision.id}`, now:new Date(now),
      emailFrequencyWindowMs:marketingFrequencyWindowMs('email',platform.config),
      candidates:[], schedule:new Map(), reconciliationWindowMs:{email:reconciliation},
      mailProvider:platform.config.mailProvider,
      reputationSince:now-platform.config.deliverabilityReportingWindowDays*86400000,
    })
    if (approved.kind !== 'staged') return false
    // NOT NULL makes a failed guarded approval abort the whole D1 batch.
    batch.push(db.prepare(`INSERT INTO ${flow.nodes}(revision_id,flow_id,position,${flow.hours},reconciliation_ms)
      VALUES((SELECT id FROM campaign_revisions WHERE id=? AND state='approved'),?,?,?,?)`)
      .bind(revision.id,id,index+1,delay,reconciliation))
  }
  return true
}

export async function activateWelcome(platform: Platform, repository: LifecycleRepository, plan: WelcomePlan,
  nodes: Awaited<ReturnType<typeof checkWelcome>>, agent: IssueCommitment, sponsor: string) {
  const db = platform.database.$client, now = Date.now(), ends = now + lifetime
  const {revision_id:id, version, max_contacts} = plan.review
  const limits = plan.settings.limits
  if (!limits || plan.blockers.length || nodes.some(node => node.blockers.length)) return false
  const generation = await db.prepare('SELECT generation FROM audience_source_authority WHERE id=1').first<number>('generation')
  if (generation === null) return false
  const authority = `EXISTS (SELECT 1 FROM agent_door_audit d
    JOIN lifecycle_audit_entries grant_event ON grant_event.id=(${latestWelcome})
    ${admitted('running','activate')}
    AND d.id=? AND d.agent=? AND a.sponsor=? AND json_extract(d.row,'$.resource.id')=?
    AND grant_event.id=? AND json_extract(grant_event.detail_json,'$.business')=membership.business
    AND COALESCE((SELECT generation FROM open_tracking_settings WHERE id=1),0)=?
    AND EXISTS(SELECT 1 FROM flow_draft_revisions WHERE id=? AND graph_json=?)
    AND NOT EXISTS(SELECT 1 FROM welcome_edits WHERE previous_id=?)
    ${version ? 'AND '+sameManager+' AND '+validNodes : ''})`
  const proof = [...installationValues(platform.agentInstallation),agent.executionId,agent.id,sponsor,id,
    plan.settings.id,plan.opens.generation,id,plan.saved.graph_json,id]
  const batch = [version
    ? db.prepare(`UPDATE welcome_runs AS w SET decision_id=?,version=version+1,state='live'
        WHERE revision_id=? AND version=? AND state='paused' AND review_digest=? AND ends_at>? AND ${authority}`)
        .bind(agent.executionId,id,version,plan.digest,now,...proof)
    : db.prepare(`INSERT INTO welcome_runs(revision_id,decision_id,delegation_id,review_digest,state,version,
        max_contacts,daily_attempts,open_generation,started_at,ends_at)
        SELECT ?,?,?,?,'live',1,?,?,?,?,? WHERE ${authority}`)
        .bind(id,agent.executionId,plan.settings.id,plan.digest,max_contacts,limits.dailyAttempts,
          plan.opens.generation,now,ends,...proof)]
  if (!version && !await stageMessages(platform,repository,plan,nodes,agent,sponsor,batch,generation,now,ends,
    {runs:'welcome_runs',nodes:'welcome_nodes',hours:'delay_hours'})) return false
  const detail = {...plan.review,version:version+1,decision:agent.executionId,operation:agent.operationId,
    delegation:plan.settings.id,maximumUsdCents:plan.amount,approvedBy:agent.approvedBy}
  batch.push(db.prepare(`INSERT INTO lifecycle_audit_entries
    (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
    SELECT ?,?,'flow',revision_id,?,'agent',?,?,?,? FROM welcome_runs WHERE revision_id=? AND decision_id=?`)
    .bind(crypto.randomUUID(),'welcome:'+agent.executionId,version?'welcome.resumed':'welcome.activated',
      agent.id,JSON.stringify(detail),now,now,id,agent.executionId))
  try {
    return (await agent.batch(batch))[0].meta.changes === 1
  } catch (error) {
    if (/constraint failed: (welcome_runs|welcome_nodes)|unique constraint failed: index 'welcome_one_running'/i.test(String(error))) return false
    throw error
  }
}
