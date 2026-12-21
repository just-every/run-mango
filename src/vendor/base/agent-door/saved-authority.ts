import { tokenRevocationSql } from '../agent-access-revocation/index.ts'
import { refused } from './answers.ts'
import type { SavedApproval } from './approvals.ts'
import type { SqlGuard } from './audit.ts'
import { businessRunning } from './business-state.ts'
import { savedPrincipal } from './principal.ts'
import type { Runtime, ToolContext } from './types.ts'

export function businessHold(saved: SavedApproval) {
  return savedPrincipal(saved.principal, saved.door).source === 'business'
}

/** The original identity is never filled in from an approver or a polling credential. */
export function unbound(saved: SavedApproval) {
  if (!businessHold(saved)) return false
  const a = saved.businessAuthority
  return !a || ![a.issuer, a.origin, a.installation, a.business, a.subject, a.tokenId, saved.principal.consent]
    .every(id => typeof id === 'string' && id.trim()) || !Number.isFinite(a.exp)
}

/** Shared by insertion, pre-run checks and the first write in the native batch. */
export function authorityGuard(rt: Runtime, saved: SavedApproval, seq: number | null): SqlGuard {
  const { trust, origin, people } = rt.options
  const a = saved.businessAuthority
  if (!a || unbound(saved) || !trust || a.issuer !== trust.issuer || a.origin !== origin ||
      a.origin !== trust.appOrigin || a.installation !== trust.installationId || !Number.isFinite(rt.now()))
    return { sql: '0', bindings: [] }
  const { agent, person, consent } = saved.principal
  // D1 time closes a queueing delay after the Worker bound its own clock.
  const now = "max(?,unixepoch('subsec')*1000)"
  return {
    sql: `? > ${now} AND (${people.businessRunningSql ?? '1'})
      AND (SELECT count(*) FROM sqlite_schema WHERE type='trigger'
        AND name IN ('agent_door_approval_withdrawn','agent_door_approval_retired','agent_door_approval_policy'))=3
      AND EXISTS(SELECT 1 FROM agent_door_state WHERE id=1 AND local_paused=0
        AND json_extract(envelope,'$.iss')=? AND json_extract(envelope,'$.aud')=?
        AND json_extract(envelope,'$.business')=? AND json_extract(envelope,'$.sub')=?
        AND json_extract(envelope,'$.seq')=? AND json_extract(envelope,'$.revision') IS ?
        AND json_extract(envelope,'$.paused')=0 AND json_extract(envelope,'$.exp')*1000 > ${now}
        AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.consents') WHERE value=?)
        AND NOT EXISTS(SELECT 1 FROM json_each(envelope,'$.revoked.agents') WHERE value=?))
      AND EXISTS(SELECT 1 FROM agent_door_agents WHERE id=? AND sponsor=? AND revoked=0)
      AND NOT EXISTS(${tokenRevocationSql})`,
    bindings: [Math.min(a.exp * 1000, Date.parse(saved.expires_at)), rt.now(),
      a.issuer, a.origin, a.business, a.installation, seq, saved.revision, rt.now(), consent!, agent.id,
      agent.id, person.id, a.issuer, a.origin, a.business, a.installation, a.tokenId, a.exp],
  }
}

export interface ApprovalExecution {
  id: string; saved: SavedApproval; seq: number | null; reread?: boolean; dispatched?: boolean; committed?: boolean
  runner?: { id: string; audit: string; marks: string; recheck(): Promise<void> }
}

function executionGuard(rt: Runtime, execution: ApprovalExecution): SqlGuard {
  const { id, saved, seq, reread } = execution
  const guard = authorityGuard(rt, saved, seq)
  return {
    sql: `EXISTS(SELECT 1 FROM agent_door_approvals WHERE id=? AND state=?
      AND json_extract(saved,'$.decision_id')=? AND json_extract(saved,'$.businessAuthority')=json(?)
      AND json_extract(saved,'$.withdrawn') IS NULL
      AND json_extract(saved,'$.nativeCommitted') IS NULL AND json_extract(saved,'$.tombstone') IS NULL)
      AND ${guard.sql}`,
    bindings: [id, reread ? 'executed' : 'executing', saved.decision_id, JSON.stringify(saved.businessAuthority), ...guard.bindings],
  }
}

export async function checkApproval(rt: Runtime, execution: ApprovalExecution) {
  const { saved } = execution
  if (!businessHold(saved)) return
  if (unbound(saved)) throw refused('approval_unbound')
  if (!await businessRunning(rt.options.people)) throw refused('sponsor_unavailable')
  const sponsor = await rt.options.people.sponsor({ sub: saved.businessAuthority!.subject })
  if (!sponsor?.active || sponsor.id !== saved.principal.person.id ||
      sponsor.email.trim().toLowerCase() !== saved.principal.person.email.trim().toLowerCase()) throw refused('sponsor_unavailable')
  const guard = executionGuard(rt, execution)
  if (!await rt.options.db.prepare(`SELECT 1 WHERE ${guard.sql}`).bind(...guard.bindings).first()) throw refused('approval_authority_lost')
}

/** SQLite aborts the entire D1 batch on an invalid JSON path (also used by erasure).
 * A zero-row effect must abort before any dependent statement can run. */
export function approvalBatch(rt: Runtime, execution: ApprovalExecution, stage?: { guard: SqlGuard; final: boolean }): NonNullable<ToolContext['approvalBatch']> {
  const { db, people } = rt.options
  return async (effect, dependents = []) => {
    if (!people.businessRunningSql) throw refused('approval_authority_lost')
    const guard = executionGuard(rt, execution)
    const where = stage ? `(${guard.sql}) AND (${stage.guard.sql})` : guard.sql
    const bindings = [...guard.bindings, ...stage?.guard.bindings ?? []]
    const check = (predicate: string, reason: string) => db.prepare(`SELECT CASE WHEN ${predicate} THEN 1 ELSE json_extract('[]','$[${reason}') END`)
    const admission = stage && !stage.final
      ? [check(where, 'approval_authority_lost').bind(...bindings)]
      : [db.prepare(`UPDATE agent_door_approvals SET saved=json_set(saved,'$.nativeCommitted',1)
          WHERE id=? AND ${where}`).bind(execution.id, ...bindings), check('changes()=1', 'approval_authority_lost')]
    try {
      const results = await db.batch([...admission, effect, check('changes()=1', 'approval_effect_conflict'), ...dependents])
      execution.committed = true
      return [results[admission.length]!, ...results.slice(admission.length + 2)]
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : ''
      if (message.includes('$[approval_authority_lost')) throw refused('approval_authority_lost')
      if (message.includes('$[approval_effect_conflict')) throw refused('conflict')
      throw cause
    }
  }
}
