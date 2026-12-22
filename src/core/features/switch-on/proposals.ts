import { ulid } from '@/core/shared/ids'

export type Proposal = {
  ref: string; kind: 'issue' | 'welcome'; subject: string; words: string; audience: string; campaignId: string | null; note: string
  /** The span the mail would have gone out in. One moment for an issue. */
  from: number; to: number
  /** Everyone Mango counted, with when each would have been sent to. Null when Mango could not count them. */
  people: Array<{ email: string; at: number }> | null
  stated: number | null
}
type Agent = { id: string; name: string }
const page = 5000

/** Replace one proposal under the manager's own ref. The proposal row leads the batch. */
export function saveProposal(db: D1Database, agent: Agent, proposal: Proposal, now: number) {
  const { people } = proposal, own = '(SELECT id FROM switchon_proposals WHERE agent_id=? AND ref=?)'
  const statements = [
    db.prepare(`INSERT INTO switchon_proposals(id,agent_id,agent_name,ref,kind,subject,words,audience,campaign_id,would_from,would_to,counted,stated_people,note,recorded_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(agent_id,ref) DO UPDATE SET agent_name=excluded.agent_name,kind=excluded.kind,subject=excluded.subject,
        words=excluded.words,audience=excluded.audience,campaign_id=excluded.campaign_id,would_from=excluded.would_from,would_to=excluded.would_to,
        counted=excluded.counted,stated_people=excluded.stated_people,note=excluded.note,recorded_at=excluded.recorded_at`)
      .bind(ulid(now), agent.id, agent.name, proposal.ref, proposal.kind, proposal.subject, proposal.words, proposal.audience, proposal.campaignId,
        proposal.from, proposal.to, people ? 1 : 0, proposal.stated, proposal.note, now),
    db.prepare(`DELETE FROM switchon_people WHERE proposal_id=${own}`).bind(agent.id, proposal.ref),
  ]
  for (let start = 0; start < (people?.length ?? 0); start += page) statements.push(db.prepare(`INSERT OR IGNORE INTO switchon_people(proposal_id,address_id,would_at)
    SELECT ${own},a.id,json_extract(j.value,'$.at') FROM json_each(?) j JOIN contact_email_addresses a ON a.email=json_extract(j.value,'$.email')`)
    .bind(agent.id, proposal.ref, JSON.stringify(people!.slice(start, start + page))))
  return statements
}

export const removeProposal = (db: D1Database, agent: Agent, ref: string) =>
  db.prepare('DELETE FROM switchon_proposals WHERE agent_id=? AND ref=?').bind(agent.id, ref)

/** The manager's whole current list of what it needs from the owner. */
export const saveNeeds = (db: D1Database, agent: Agent, needs: string[], now: number) =>
  db.prepare(`INSERT INTO switchon_needs(agent_id,agent_name,needs_json,recorded_at) VALUES(?,?,?,?)
    ON CONFLICT(agent_id) DO UPDATE SET agent_name=excluded.agent_name,needs_json=excluded.needs_json,recorded_at=excluded.recorded_at`)
    .bind(agent.id, agent.name, JSON.stringify(needs), now)

/** When each address first confirmed the newsletter, for those who did so in [from,to). */
export async function firstConfirmations(db: D1Database, from: number, to: number) {
  return (await db.prepare(`SELECT destination email,min(confirmed_at) at FROM consent_evidence
    WHERE channel='email' AND message_category='newsletter' AND confirmed_at IS NOT NULL
    GROUP BY destination HAVING min(confirmed_at)>=? AND min(confirmed_at)<?`).bind(from, to).all<{ email: string; at: number }>()).results
}
