import { nativeBatch } from './native-batch'
import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { activateWelcome } from '../flows/welcome-activation'
import { checkWelcome, type WelcomePlan } from '../flows/welcome-plan'
import { closeWelcome } from '../flows/welcome-control'
import { sameManager } from '../flows/welcome-authority'
import { admitted, installationValues } from '../lifecycle/schedule-authority'
import { execution } from './issue-schedule'
import { changed, digest, outputSchema, planFor, proposed, redact, revision, target, welcomeClasses } from './welcome-tools'
import type { NewsletterDesk } from './newsletter-desk'

const version = {type:'integer',minimum:0}
const activation = {...proposed,version,review_digest:digest}

export function welcomeActivate(desk:()=>NewsletterDesk) {
  const name = 'mango.flows.activate'
  let plan: WelcomePlan
  return defineTool({
    name,title:'Activate or resume a reviewed welcome',
    description:'Copy activation unchanged from mango.flows.preview. Authorizes up to max_contacts new confirmed readers within the reviewed enrollment and completion periods. A paused version resumes under a fresh full policy decision. Review holds all handoffs. Reconcile in mango.flows.report.',
    scope:'flows:activate',readOnly:false,classes:['commitment','external','live','money'],
    clauses:['FLOW-008','FLOW-009','SURFACE-005','SURFACE-006'],
    inputSchema:{type:'object',properties:activation,required:Object.keys(activation),additionalProperties:false},
    outputSchema,target,
    async classify(args,_ctx,completed) {
      if (completed) return [...completed]
      plan = await planFor(desk(),args)
      if (plan.review.review_digest !== args.review_digest || plan.review.version !== args.version
        || plan.blockers.includes('superseded')) throw changed()
      return welcomeClasses(plan)
    },
    summary:args=>({
      target:{id:plan.review.revision_id,name:args.version?'Resume welcome':'Activate welcome'},
      ...(plan.amount ? {amount:{value:plan.amount,currency:'USD'},payee:plan.provider} : {}),
      items:[`Up to ${plan.review.max_contacts} new confirmed newsletter subscribers, ${plan.exposure} emails.`,
        plan.clock
          ? `Enroll before ${new Date(plan.clock.cutoff_at).toISOString()}, last handoff before ${new Date(plan.clock.last_handoff_at).toISOString()}.`
          : `Enroll before hour ${plan.timing.cutoff_hours}, last handoff before hour ${plan.timing.last_handoff_hours} from activation. Reserve ${plan.timing.required_hours} hours.`,
        `Delegation ${plan.settings.id}, up to ${plan.amount ?? 'unknown'} USD cents including retries.`,
        `Clicks ${plan.review.tracking_enabled?'on':'off'}, open estimates ${plan.opens.enabled?'on':'off'}.`,
        ...plan.messages.map(m=>`After ${m.delay} hours — ${redact(m.subject)}`),`Review ${plan.review.review_digest}`],
    }),
    async run(_args,ctx) {
      const work = desk(), platform = work.services.lifecycleRuntime.platform
      const {id,decision,reviewers} = await execution(ctx,name)
      if (decision === 'review' && !await work.canReview(ctx,JSON.parse(reviewers ?? '[]')))
        throw new ToolRefusal('invalid_arguments','The Business must designate a reviewer with access to /agents.')
      const nodes = await checkWelcome(plan,platform,work.repository)
      const blockers = [...plan.blockers,...nodes.flatMap(node=>node.blockers)]
      const {revision_id,version} = plan.review
      if (blockers.length) return {result:{activated:false,revision_id,version,blockers}}
      const activated = await activateWelcome(platform,work.repository,plan,nodes,{
        batch:nativeBatch(ctx),id:ctx.agent.id,name:ctx.agent.name,operationId:ctx.operationId,executionId:id,delegationId:plan.settings.id,
        approvedBy:ctx.approvers.map(p=>p.id),audienceId:'confirmed-newsletter-signup',reviewDigest:plan.review.review_digest,
        reviewMode:decision==='review'?'pre_send':undefined,
      },ctx.person.id)
      if (!activated) throw changed()
      return {result:{activated,revision_id,version:version+1,decision,operation_id:ctx.operationId,
        timing:plan.timing,delivery:decision==='review'?'awaiting_review':'scheduled',maximum_messages:plan.exposure,maximum_usd_cents:plan.amount},
        undo:{revision_id,decision:id,version:version+1}}
    },
    async undo(saved,ctx) {
      const {revision_id,decision,version} = saved as {revision_id:string;decision:string;version:number}
      const [event] = await ctx.db.batch(closeWelcome(ctx.db,'retired',ctx.person.id,'operator',ctx.now(),
        `w.revision_id=? AND w.decision_id=? AND (w.version=? OR (w.state='paused' AND w.version=?))`,
        [revision_id,decision,version,version+1]))
      if (!event.meta.changes) throw new ToolRefusal('undo_unavailable','The flow changed. Check its current version and remaining work.')
    },
  })
}

export const welcomePause = (desk:()=>NewsletterDesk) => defineTool({
  name:'mango.flows.pause',title:'Pause or retire your welcome series',
  description:'Use revision_id and version from mango.flows.report. Pause queues confirmations within their original windows. Retire permanently stops unsent work. Neither recalls a handoff.',
  scope:'flows:pause',readOnly:false,classes:['live'],clauses:['FLOW-011','SURFACE-006'],
  inputSchema:{type:'object',properties:{revision_id:revision,version,action:{type:'string',enum:['pause','retire']}},
    required:['revision_id','version','action'],additionalProperties:false},
  outputSchema,target,
  classify:args=>[{class:'live',facts:{measure:1,service:'welcome:'+args.revision_id}}],
  summary:args=>({target:{id:args.revision_id as string,name:'Welcome series'},
    items:[args.action==='pause'?'Pause and queue new confirmations':'Retire and cancel remaining work','Version '+args.version]}),
  async run(args,ctx) {
    const state = args.action==='pause'?'paused':'retired'
    // Drafts and stale versions have nothing to stop. A guarded approval
    // batch requires one real effect. Repeat the version check in that write.
    const current = await ctx.db.prepare(`SELECT 1 FROM welcome_runs
      WHERE revision_id=? AND version=? AND state NOT IN ('retired',?)`)
      .bind(args.revision_id,args.version,state).first()
    if (!current) return {result:{revision_id:args.revision_id,applied:false,
      next:'Check the current version and prior handoffs with mango.flows.report.'}}
    const guard = `w.revision_id=? AND w.version=? AND EXISTS(SELECT 1 FROM agent_door_audit d
      ${admitted('running','pause')}
      AND d.agent=? AND a.sponsor=? AND json_extract(d.row,'$.operation_id')=?
      AND json_extract(d.row,'$.resource.id')=w.revision_id AND ${sameManager})`
    const [event] = await nativeBatch(ctx)(closeWelcome(ctx.db,state,ctx.agent.id,'agent',ctx.now(),guard,
      [args.revision_id,args.version,...installationValues(desk().services.lifecycleRuntime.platform.agentInstallation),
        ctx.agent.id,ctx.person.id,ctx.operationId]))
    const applied = event.meta.changes === 1
    return {result:{revision_id:args.revision_id,applied,...(applied?{state,version:Number(args.version)+1}:{}),
      next:'Check the current version and prior handoffs with mango.flows.report.'}}
  },
})
