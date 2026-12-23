import { ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import type { Platform } from '@/core/shared/platform'
import { installation, runningFormDecision } from '../audience/landing-pages/authority'
import { landingInput } from '../audience/landing-pages/model'

const available = "NOT EXISTS(SELECT 1 FROM audience_erasures WHERE state='pending')"
export const list = { type: 'string', const: 'newsletter', description: 'Native newsletter email list. Landing pages always require confirmation.' }
export const formId = { type: 'string', pattern: '^form_[A-Z0-9]{26}$' }
export const revisionId = { type: 'string', pattern: '^[A-Z0-9]{26}$' }
export const slug = { type: 'string', maxLength: 70, pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' }
export const standard = () => [{ class: 'standard' as const, facts: { measure: 1 } }]
export const changed = () => new ToolRefusal('approval_evidence_changed',
  'The form, publication or authority changed. This attempt changed no page and sent nothing. Check your newsletter form with mango.forms.review before any new action.')
export const invalid = (message: string) => new ToolRefusal('invalid_arguments', message)

type RecordRow = {
  form_id: string; id: string; slug: string; version: number; page_json: string; image_base64: string | null
  published_at: number | null; unpublished_at: number | null; published_revision: string | null
}

// Scope every lookup to this agent and current sponsor in this Business.
// A slug helps recover a lost creation response. It never selects a write.
export async function ownedForm(ctx: ToolContext, args: Record<string, unknown>) {
  const row = await ctx.db.prepare(`SELECT f.form_id,f.id,f.version,f.slug,f.page_json,f.image_base64,
      p.published_at,p.unpublished_at,v.id published_revision
    FROM signup_form_revisions f
    LEFT JOIN signup_landing_pages p ON p.id=f.form_id
    LEFT JOIN signup_form_revisions v ON v.form_id=p.id AND v.published_at=p.published_at
    WHERE ${args.form_id ? 'f.form_id=?' : 'f.slug=?'} AND f.agent_id=? AND f.sponsor_id=?
      AND ${available}
      AND f.business=(SELECT json_extract(document,'$.business') FROM bs_settings WHERE singleton=1 AND stopped=0)
    ORDER BY f.version DESC LIMIT 1`).bind(args.form_id ?? args.slug,ctx.agent.id,ctx.person.id).first<RecordRow>()
  if (!row || (args.slug && args.slug !== row.slug)) throw new ToolRefusal('approval_evidence_changed',
    'Mango finds no signup form that you saved under this form_id or slug and may use now. A page somebody else made is not shown to you. This attempt changed no page and sent nothing. '
      + 'Save a new one with mango.forms.draft, or copy the form_id from its answer.')
  return row
}

export type FormRecord = Awaited<ReturnType<typeof ownedForm>>
export function formPage(form: FormRecord) {
  const input = landingInput.safeParse(JSON.parse(form.page_json))
  if (!input.success || input.data.slug !== form.slug || input.data.challengeEnabled !== 'true'
    || input.data.template === 'lead-magnet') throw changed()
  return input.data
}

export async function formTarget(args: Record<string, unknown>, ctx: ToolContext) {
  if (!args.form_id) return null
  const row = await ctx.db.prepare(`SELECT id FROM signup_form_revisions WHERE form_id=? AND id=?
    AND agent_id=? AND sponsor_id=? AND business=(SELECT json_extract(document,'$.business') FROM bs_settings WHERE singleton=1)`)
    .bind(args.form_id,args.revision_id,ctx.agent.id,ctx.person.id).first<{id:string}>()
  return row && {kind:'signup-form-revision',id:row.id}
}

// A policy approval executes under a new audit ID with the original operation.
// Resolve it from the running decision, never from a caller-supplied identity.
export async function formExecution(ctx: ToolContext, platform: Platform, action: 'draft'|'publish'|'unpublish', revision?: string) {
  const record = await ctx.db.prepare(`SELECT d.id,m.business,json_extract(d.row,'$.decision') decision,
      json_extract(d.evidence,'$.document.reviewers') reviewers,
      json_type(d.evidence,'$.document.spend.caps') caps
    FROM agent_door_audit d JOIN agent_door_relay m ON m.decision_id=d.id
    WHERE d.agent=? AND json_extract(d.row,'$.operation_id')=? AND json_extract(d.row,'$.outcome')='running'
      AND json_extract(d.row,'$.sponsor.id')=? AND json_extract(d.row,'$.consent')=?
      AND json_extract(d.row,'$.resource.id') IS ? AND json_extract(d.row,'$.tool')=?
      AND EXISTS (SELECT 1 FROM json_each(d.row,'$.scopes') WHERE value=?)`)
    .bind(ctx.agent.id,ctx.operationId,ctx.person.id,ctx.consent ?? null,revision ?? null,
      'mango.forms.' + action,'forms:' + (action === 'draft' ? 'write' : action))
    .first<{id:string; business:string; caps:string|null; decision:string; reviewers:string|null}>()
  if (!record || !ctx.consent) throw changed()
  if (action === 'publish' && record.caps) throw new ToolRefusal('spend_caps_not_enforced',
    'Mango cannot enforce provider spending caps for public confirmation mail. The form remains unchanged.')
  return { ...record, guard: { sql: runningFormDecision + ' AND ' + available, values: [...installation(platform.agentInstallation),record.id] } }
}
