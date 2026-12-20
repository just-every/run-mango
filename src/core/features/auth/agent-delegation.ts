import { z } from 'zod'

export const delegationSchema = z.object({ subjectTests: z.boolean(), retrospective: z.boolean() }).strict()

// The owner event is also the version. Changing either option invalidates
// unfinished delegations, even if a later change restores the same values.
export const latestDelegation = `SELECT id FROM lifecycle_audit_entries
  WHERE entity_type='setting' AND entity_id='agent-delegation' AND action='campaign.delegation-changed'
  ORDER BY occurred_at DESC,id DESC LIMIT 1`

export const currentDelegation = `SELECT id FROM lifecycle_audit_entries
    WHERE id=(${latestDelegation}) AND json_extract(detail_json,'$.business')=(
      SELECT json_extract(document,'$.business') FROM bs_settings WHERE singleton=1 AND stopped=0)`

export async function agentDelegation(db: D1Database) {
  const row = await db.prepare(`SELECT id,detail_json FROM lifecycle_audit_entries WHERE id=(${currentDelegation})`)
    .first<{ id: string; detail_json: string }>()
  return delegationFrom(row)
}

export function delegationFrom(row: { id: string | null; detail_json: string | null } | null) {
  const options = row?.detail_json && delegationSchema.safeParse(JSON.parse(row.detail_json).delegation)
  return row?.id && options && options.success ? { id: row.id, ...options.data }
    : { id: 'disabled', subjectTests: false, retrospective: false }
}
