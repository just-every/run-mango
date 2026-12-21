import { nativeBatch } from './native-batch'
import { defineTool, ToolRefusal, type ClassAndFacts, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { saveFlowDraft, welcomeGraph, type WelcomeMessage } from '../flows/drafts'
import { checkWelcome, welcomePlan, type WelcomePlan } from '../flows/welcome-plan'
import { welcomeReport } from '../flows/welcome-report'
import type { NewsletterDesk } from './newsletter-desk'

export const revision = { type:'string', pattern:'^[A-Za-z0-9-]{1,100}$' }
export const digest = { type:'string', pattern:'^[0-9a-f]{64}$' }
export const proposed = { revision_id:revision, max_contacts:{ type:'integer',minimum:1,maximum:10000 },
  tracking_enabled:{type:'boolean'} }
export const outputSchema = {type:'object' as const}
export const changed = () => new ToolRefusal('approval_evidence_changed',
  'Check the current saved welcome and its version with mango.flows.report and mango.flows.preview.')
export async function target(args: Record<string,unknown>, ctx: ToolContext) {
  // Staff drafts remain available by exact revision. For a delegated draft,
  // resolve its original operation even when approval used a later execution.
  const row = await ctx.db.prepare(`SELECT f.id FROM flow_draft_revisions f
    LEFT JOIN lifecycle_audit_entries save ON save.entity_type='flow' AND save.entity_id=f.id
      AND save.action='flow-draft-saved' AND save.actor_type='agent'
    WHERE f.id=? AND (save.id IS NULL OR EXISTS (
      SELECT 1 FROM agent_door_audit d JOIN agent_door_relay m ON m.decision_id=d.id
      JOIN bs_settings b ON b.singleton=1 AND b.stopped=0 AND json_extract(b.document,'$.business')=m.business
      WHERE d.id=substr(save.operation_key,length('flow-draft:')+1)
        AND save.actor_id=d.agent AND d.agent=? AND json_extract(d.row,'$.sponsor.id')=?
        AND json_extract(d.row,'$.tool')='mango.flows.draft'))`)
    .bind(args.revision_id,ctx.agent.id,ctx.person.id).first<{id:string}>()
  if (!row) throw changed()
  return {kind:'flow-revision',id:row.id}
}
export async function planFor(work: NewsletterDesk, args: Record<string,unknown>) {
  const plan = await welcomePlan(work.services.lifecycleRuntime.platform,args.revision_id as string,
    args.max_contacts as number,args.tracking_enabled as boolean)
  if (!plan) throw new ToolRefusal('invalid_arguments',
    'Choose a saved welcome with one to four emails, a 24–168 hour delay between messages and a final exit.')
  return plan
}
export const welcomeClasses = (plan: WelcomePlan): ClassAndFacts[] => {
  const classes: ClassAndFacts[] = [
    {class:'commitment',facts:{measure:plan.amount ?? 0,currency:'USD',counterparty:'known'}},
    {class:'external',facts:{measure:plan.exposure,counterparty:'new'}},
    {class:'live',facts:{measure:1,service:'welcome:'+plan.review.revision_id}},
  ]
  if (plan.amount) classes.push({class:'money',facts:{measure:plan.amount,currency:'USD',counterparty:'known',provider:plan.provider}})
  return classes
}
const standard = (): ClassAndFacts[] => [{class:'standard',facts:{measure:1}}]

export const welcomeDraft = defineTool({
  name:'mango.flows.draft', title:'Save a welcome series',
  description:'Save the native welcome starter or supply messages in order. Use delay_hours 0 first, then 24–168. Mango generates plain text and compliance footers. Pass previous_id and its draft_stamp together to supersede a draft. Never sends.',
  scope:'flows:write',readOnly:false,classes:['standard'],clauses:['FLOW-001','FLOW-012','FLOW-015','SURFACE-002'],
  inputSchema:{type:'object',properties:{
    name:{type:'string',minLength:1,maxLength:100},previous_id:revision,draft_stamp:digest,
    messages:{type:'array',minItems:1,maxItems:4,items:{type:'object',properties:{
      subject:{type:'string',minLength:1,maxLength:250},preheader:{type:'string',minLength:1,maxLength:250},
      html:{type:'string',minLength:1,maxLength:50000},delay_hours:{type:'integer',minimum:0,maximum:168},
    },required:['subject','preheader','html','delay_hours'],additionalProperties:false}},
  },required:['name'],additionalProperties:false},outputSchema,
  target:(args,ctx)=>args.previous_id ? target({revision_id:args.previous_id},ctx) : null,
  classify:standard,summary:args=>({items:['Save a welcome draft',args.previous_id?'Supersede '+args.previous_id:'New draft']}),
  async run(args,ctx) {
    const messages = args.messages as WelcomeMessage[] | undefined
    if (!!args.previous_id !== !!args.draft_stamp || messages?.some((m,i) => i ? m.delay_hours < 24 : m.delay_hours !== 0))
      throw new ToolRefusal('invalid_arguments','Pair previous_id with draft_stamp and start at zero with at least 24 hours between messages.')
    const saved = await saveFlowDraft(ctx.db,welcomeGraph(args.name as string,messages),{
      batch:nativeBatch(ctx),id:ctx.agent.id,agentOperation:ctx.operationId,
      previous:args.previous_id ? {id:args.previous_id as string,stamp:args.draft_stamp as string} : undefined,
    })
    if ('error' in saved) throw changed()
    return {result:{revision_id:saved.id,draft_stamp:saved.stamp,state:'draft',next:'Use mango.flows.preview before activation.'}}
  },
})

export const redact = (value:string) => value.replace(/https?:\/\/\S+|\S+@\S+/gi,'[link or address]')
export const welcomePreview = (desk:()=>NewsletterDesk) => defineTool({
  name:'mango.flows.preview',title:'Preview a saved welcome and check each email',
  description:'Choose the exact saved revision, total new subscribers and click tracking. Inspect message text, checks, enrollment cutoff, last handoff, waits, installation limits, tracking and worst-case USD cents. Copy activation unchanged. No enrollment or send.',
  scope:'flows:read',readOnly:true,untrusted:true,classes:['standard'],clauses:['FLOW-008','MSG-007','SURFACE-007'],
  inputSchema:{type:'object',properties:proposed,required:Object.keys(proposed),additionalProperties:false},
  outputSchema,classify:standard,target,
  async run(args,ctx) {
    const work = desk(), plan = await planFor(work,args)
    const nodes = await checkWelcome(plan,work.services.lifecycleRuntime.platform,work.repository)
    const blockers = [...plan.blockers,...nodes.flatMap(n=>n.blockers)]
    return {result:{
      authority:await work.welcomeDecision(ctx,welcomeClasses(plan)),
      activation:plan.review, draft_stamp:plan.saved.stamp, blockers,
      delegation_id:plan.settings.id, limits:plan.settings.limits, provider:plan.provider,
      maximum_usd_cents:plan.amount, maximum_messages:plan.exposure, open_estimates:plan.opens.enabled,
      analytics_tags:plan.analytics.enabled, trigger:'First new confirmed newsletter signup after activation',
      sender_name:redact(plan.sender.displayName),frequency_hours:24,lifetime_days:plan.timing.last_handoff_hours/24,
      timing:plan.timing, current:plan.clock,send_window_hours:6,
      messages:plan.messages.map((m,i)=>({
        position:i+1,delay_hours:m.delay,subject:redact(m.subject),preheader:redact(m.preheader),
        text:redact(m.text),links:m.links.length,blockers:nodes[i].blockers,
      })),
      next:blockers.length?'Resolve blockers before activation.':'Use mango.flows.activate with a new idempotency_key. Company policy decides.',
    }}
  },
})

export const flowReport = (desk:()=>NewsletterDesk) => defineTool({
  name:'mango.flows.report',title:'Reconcile a welcome series',
  description:'Read state, version, review, holds, per-step queue, acceptance, delivery, exits, engagement and recorded costs. Counts only. Never retry an unknown handoff.',
  scope:'flows:read',readOnly:true,classes:['standard'],clauses:['FLOW-010','FLOW-013','SURFACE-007'],
  inputSchema:{type:'object',properties:{revision_id:revision},required:['revision_id'],additionalProperties:false},
  outputSchema,classify:standard,target,
  async run(args) { return {result:await welcomeReport(desk().services.lifecycleRuntime.platform,args.revision_id as string)} },
})
