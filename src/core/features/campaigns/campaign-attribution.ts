export type AttributedOperator = {operatorId:string;operatorName:string|null;occurredAt:number};
/** A company's agent that drafted the campaign through the agent door, for the person it acted for. */
export type PreparedBy = {agentName:string;forName:string|null;occurredAt:number};
export type CampaignAttribution = {
  campaignAuthor:AttributedOperator|null;
  preparedBy:PreparedBy|null;
  /** `approvedBy` names the people who said yes in Approvals; null where company policy needed nobody. */
  scheduledBy?:PreparedBy&{approvedBy:string|null};
  revisionApprover:AttributedOperator|null;
};

/** SQL: today's names of the people whose yes an agent's schedule carried, or null. */
export const approverNames=(detail:string)=>`(SELECT group_concat(COALESCE(y.display_name,'a removed operator'),', ')
  FROM json_each(${detail},'$.schedule.approvedBy') j LEFT JOIN operators y ON y.id=j.value)`;

/** Historical profiles survive removal; native operator status grants no authority here. */
export async function campaignAttribution(db:D1Database,campaignId:string,revisionId:string):Promise<CampaignAttribution> {
  const [author,approver,agent,schedule]=await db.batch([
    db.prepare(`SELECT t.actor_id AS operatorId,o.display_name AS operatorName,t.occurred_at AS occurredAt
      FROM campaign_state_transitions t LEFT JOIN operators o ON o.id=t.actor_id
      WHERE t.campaign_id=? AND t.actor_type='operator' AND t.reason='draft-created'
      ORDER BY t.occurred_at,t.id LIMIT 1`).bind(campaignId),
    db.prepare(`SELECT r.approved_by_operator_id AS operatorId,o.display_name AS operatorName,r.approved_at AS occurredAt
      FROM campaign_revisions r LEFT JOIN operators o ON o.id=r.approved_by_operator_id
      WHERE r.id=? AND r.campaign_id=? AND r.approved_by_operator_id IS NOT NULL`).bind(revisionId,campaignId),
    db.prepare(`SELECT CASE WHEN json_valid(a.detail_json) THEN json_extract(a.detail_json,'$.agent') END AS agentName,o.display_name AS forName,a.occurred_at AS occurredAt
      FROM lifecycle_audit_entries a LEFT JOIN operators o ON o.id=CASE WHEN json_valid(a.detail_json) THEN json_extract(a.detail_json,'$.for') END
      WHERE a.entity_type='campaign' AND a.entity_id=? AND a.action='agent.draft-prepared'
      ORDER BY a.occurred_at,a.id LIMIT 1`).bind(campaignId),
    db.prepare(`SELECT json_extract(a.detail_json,'$.agent') AS agentName,o.display_name AS forName,${approverNames('a.detail_json')} AS approvedBy,a.occurred_at AS occurredAt
      FROM campaign_approval_requests ar JOIN lifecycle_audit_entries a ON a.operation_key='approval:' || ar.idempotency_key
      LEFT JOIN operators o ON o.id=ar.operator_id
      WHERE ar.campaign_id=? AND ar.revision_id=? AND a.actor_type='agent' AND a.action='approved'`).bind(campaignId,revisionId),
  ]);
  return {campaignAuthor:(author.results[0] as AttributedOperator|undefined)??null,
    preparedBy:(agent.results[0] as PreparedBy|undefined)??null,
    scheduledBy:schedule.results[0] as CampaignAttribution['scheduledBy'],
    revisionApprover:(approver.results[0] as AttributedOperator|undefined)??null};
}
