import { nativeBatch } from './native-batch'
import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { activateWelcome } from '../flows/welcome-activation'
import { checkWelcome, type WelcomePlan } from '../flows/welcome-plan'
import { activateCustomerFlow, type CustomerPlan } from '../flows/customer-plan'
import { closeCustomerFlow, closeWelcome } from '../flows/welcome-control'
import { sameManager } from '../flows/welcome-authority'
import { admitted, installationValues } from '../lifecycle/schedule-authority'
import { execution } from './issue-schedule'
import { changed, digest, flowKind, outputSchema, planFor, proposed, redact, revision, target, welcomeClasses } from './welcome-tools'
import type { NewsletterDesk } from './newsletter-desk'
import { cardHidden, cardHover, cardPictures, cardText, messageText, showMarks } from './card-text'
import { asShown, cardLines, cardWarning, flowWarning, heldNote, senderBlocked, type HeldNote } from './sender-check'

const version = {type:'integer',minimum:0}
const activation = {...proposed,version,review_digest:digest}

/** A paused flow has a fixed end. A new one is dated only when it is turned on. */
const lastSend = (plan:CustomerPlan) => plan.review.version
  ? new Date(plan.endsAt).toISOString().slice(0,10)
  : `at most ${Math.ceil((plan.endsAt-plan.startedAt)/86_400_000)} days after it is turned on`

const isCustomerFlow = async (db:D1Database, id:string) =>
  !!await db.prepare('SELECT 1 FROM customer_flow_runs WHERE revision_id=?').bind(id).first()

export function welcomeActivate(desk:()=>NewsletterDesk, hold:HeldNote) {
  const name = 'mango.flows.activate'
  let plan: WelcomePlan | CustomerPlan
  return defineTool({
    name,title:'Activate or resume a reviewed flow',
    description:'Copy activation unchanged from mango.flows.preview. For a welcome, authorizes up to max_contacts new confirmed readers for the preview’s lifetime_days, waits included. For a customer flow, authorizes up to max_contacts people named by its trigger, under the owner reason in the preview, until its last possible send. A paused version resumes under a fresh full policy decision. Review holds all handoffs. Reconcile in mango.flows.report.',
    scope:'flows:activate',readOnly:false,classes:['commitment','external','live','money'],
    clauses:['FLOW-008','FLOW-009','SURFACE-005','SURFACE-006'],
    standing:{
      words:{
        'mango.welcome':'Agents may turn on a welcome series for new confirmed subscribers, within your limits, without asking you about each one.',
        'mango.customer-service':'Agents may turn on service messages to customers, for a reason you recorded and within its limits, without asking you about each one.',
        'mango.customer-marketing':'Agents may turn on marketing messages to customers, for a reason you recorded and within its limits, without asking you about each one.',
      },
      // Read from the saved plan and the owner's recorded reason.
      kind:()=>flowKind(plan),
    },
    inputSchema:{type:'object',properties:activation,required:Object.keys(activation),additionalProperties:false},
    outputSchema,target,
    async classify(args,_ctx,completed) {
      if (completed) return [...completed]
      plan = await planFor(desk(),args)
      if (plan.review.review_digest !== args.review_digest || plan.review.version !== args.version
        || plan.blockers.includes('superseded')) throw changed()
      hold(heldNote(await desk().senderCheck(),plan.endsAt))
      return welcomeClasses(plan)
    },
    summary:async (args,ctx)=>asShown(ctx,{
      target:{id:plan.review.revision_id,name:(args.version?'Resume ':'Activate ')+('key' in plan?'customer flow':'welcome')},
      recipients:[`Up to ${plan.review.max_contacts} ${'key' in plan?'customers':'new confirmed subscribers'}`],
      // Every email of the flow, as its reader gets it. The review digest binds them.
      // Only an agent's answers leave addresses out. The person who decides reads every word.
      text:plan.messages.map(m=>`${showMarks(m.subject)}\n\n${cardText(messageText(m),plan.sender.physicalAddress)}`).join('\n\n---\n\n'),
      // A company with mail off has no payee yet. It is left out, never sent empty.
      ...(plan.amount ? {amount:{value:plan.amount,currency:'USD'},...(plan.provider ? {payee:plan.provider} : {})} : {}),
      items:[...('key' in plan ? [
        // A yes can arrive days later, so what it was shown must not move with the clock.
        `Up to ${plan.review.max_contacts} customers because of ${plan.key}, until ${plan.rules.goalEvent}, ${plan.exposure} emails, last possible send ${lastSend(plan)}.`,
        `${plan.reason?.kind==='service'?'Service messages':'Marketing to customers'}. Owner reason ${plan.reason?.id ?? 'missing'}: ${redact(plan.reason?.words ?? '')}`,
        `Up to ${plan.amount ?? 'unknown'} USD cents including retries.`,
        `Clicks ${plan.review.tracking_enabled?'on':'off'}, open estimates ${plan.opens.enabled?'on':'off'}.`,
        ...plan.messages.map(m=>`${m.delay} hours after the trigger — ${showMarks(m.subject)}`),`Review ${plan.review.review_digest}`,
      ] : [`Up to ${plan.review.max_contacts} new confirmed newsletter subscribers, ${plan.exposure} emails over ${plan.lifetime/86_400_000} days.`,
        `Delegation ${plan.settings.id}, up to ${plan.amount ?? 'unknown'} USD cents including retries.`,
        `Clicks ${plan.review.tracking_enabled?'on':'off'}, open estimates ${plan.opens.enabled?'on':'off'}.`,
        ...plan.messages.map(m=>`After ${m.delay} hours — ${showMarks(m.subject)}`),`Review ${plan.review.review_digest}`]),
        // Inboxes show it beside the subject.
        ...(await Promise.all(plan.messages.map((message,i) => cardLines(ctx,`Preview line of email ${i+1}: `,
          message.preheader.trim() || null)))).flat(),
        ...(await Promise.all(plan.messages.map((message,i) => cardLines(ctx,`Pictures in email ${i+1}: `,
          cardPictures(message.html))))).flat(),
        ...(await Promise.all(plan.messages.map((message,i) => cardLines(ctx,`Not on every screen in email ${i+1}: `,
          cardHidden(message.html,plan.sender.physicalAddress))))).flat(),
        ...(await Promise.all(plan.messages.map((message,i) => cardLines(ctx,`Shown on hover in email ${i+1}: `,
          cardHover(message.html))))).flat(),
        // Where each email leads, once more on a line of its own.
        ...(await Promise.all(plan.messages.map((message,i) => cardLines(ctx,`Links in email ${i+1}: `,
          [...new Set(message.links.map(link=>link.destinationUrl))].join(' , ') || null)))).flat(),
        ...await cardWarning(ctx,desk().senderCheck,plan.endsAt)],
    }),
    async run(_args,ctx) {
      const work = desk(), platform = work.services.lifecycleRuntime.platform
      const {id,decision,reviewers} = await execution(ctx,name)
      if (decision === 'review' && !await work.canReview(ctx,JSON.parse(reviewers ?? '[]')))
        throw new ToolRefusal('invalid_arguments','The Business must designate a reviewer with access to /agents.')
      const nodes = await checkWelcome(plan,platform,work.repository)
      const blockers = [...plan.blockers,...nodes.flatMap(node=>node.blockers)]
      const {revision_id,version} = plan.review
      // Read after the message checks above, which inspected the sender.
      const check = await work.senderCheck(), sender_check = {...check,warning:flowWarning(check,plan.endsAt)}
      if (blockers.length) return {result:{activated:false,revision_id,version,blockers,sender_check,
        next:senderBlocked(check,blockers,ctx,'Then read mango.flows.preview and ask again with a new idempotency_key.')
          ?? 'Read mango.flows.preview for the current checks. Clear blockers before a new request.'}}
      const commitment = {
        batch:nativeBatch(ctx),id:ctx.agent.id,name:ctx.agent.name,operationId:ctx.operationId,executionId:id,
        approvedBy:ctx.approvers.map(p=>p.id),reviewDigest:plan.review.review_digest,
        reviewMode:decision==='review'?'pre_send' as const:undefined,
      }
      const activated = 'key' in plan
        ? await activateCustomerFlow(platform,work.repository,plan,nodes,{...commitment,delegationId:plan.reason!.id,audienceId:'customer:'+plan.key},ctx.person.id)
        : await activateWelcome(platform,work.repository,plan,nodes,{...commitment,delegationId:plan.settings.id,audienceId:'confirmed-newsletter-signup'},ctx.person.id)
      if (!activated) throw changed()
      return {result:{activated,sender_check,revision_id,version:version+1,decision,operation_id:ctx.operationId,
        delivery:decision==='review'?'awaiting_review':'scheduled',maximum_messages:plan.exposure,maximum_usd_cents:plan.amount},
        undo:{revision_id,decision:id,version:version+1}}
    },
    async undo(saved,ctx) {
      const {revision_id,decision,version} = saved as {revision_id:string;decision:string;version:number}
      const close = await isCustomerFlow(ctx.db,revision_id) ? closeCustomerFlow : closeWelcome
      const [event] = await ctx.db.batch(close(ctx.db,'retired',ctx.person.id,'operator',ctx.now(),
        `w.revision_id=? AND w.decision_id=? AND (w.version=? OR (w.state='paused' AND w.version=?))`,
        [revision_id,decision,version,version+1]))
      if (!event.meta.changes) throw new ToolRefusal('undo_unavailable','The flow changed. Check its current version and remaining work.')
    },
  })
}

export const welcomePause = (desk:()=>NewsletterDesk) => defineTool({
  name:'mango.flows.pause',title:'Pause or retire your welcome series or customer flow',
  description:'Use revision_id and version from mango.flows.report. Pause holds what is waiting within its original send windows. Retire permanently stops unsent work. Neither recalls a handoff.',
  scope:'flows:pause',readOnly:false,classes:['live'],clauses:['FLOW-011','SURFACE-006'],
  inputSchema:{type:'object',properties:{revision_id:revision,version,action:{type:'string',enum:['pause','retire']}},
    required:['revision_id','version','action'],additionalProperties:false},
  outputSchema,target,
  classify:async (args,ctx)=>[{class:'live',facts:{measure:1,
    service:(await isCustomerFlow(ctx.db,args.revision_id as string) ? 'customer-flow:' : 'welcome:')+args.revision_id}}],
  summary:args=>({target:{id:args.revision_id as string,name:'Flow'},
    items:[args.action==='pause'?'Pause and hold waiting messages':'Retire and cancel remaining work','Version '+args.version]}),
  async run(args,ctx) {
    const state = args.action==='pause'?'paused':'retired'
    // Drafts and stale versions have nothing to stop. A guarded approval
    // batch requires one real effect. Repeat the version check in that write.
    const customer = await isCustomerFlow(ctx.db,args.revision_id as string)
    const current = await ctx.db.prepare(`SELECT 1 FROM ${customer ? 'customer_flow_runs' : 'welcome_runs'}
      WHERE revision_id=? AND version=? AND state NOT IN ('retired',?)`)
      .bind(args.revision_id,args.version,state).first()
    if (!current) return {result:{revision_id:args.revision_id,applied:false,
      next:'Check the current version and prior handoffs with mango.flows.report.'}}
    const guard = `w.revision_id=? AND w.version=? AND EXISTS(SELECT 1 FROM agent_door_audit d
      ${admitted('running','pause')}
      AND d.agent=? AND a.sponsor=? AND json_extract(d.row,'$.operation_id')=?
      AND json_extract(d.row,'$.resource.id')=w.revision_id AND ${sameManager})`
    const [event] = await nativeBatch(ctx)((customer ? closeCustomerFlow : closeWelcome)(ctx.db,state,ctx.agent.id,'agent',ctx.now(),guard,
      [args.revision_id,args.version,...installationValues(desk().services.lifecycleRuntime.platform.agentInstallation),
        ctx.agent.id,ctx.person.id,ctx.operationId]))
    const applied = event.meta.changes === 1
    return {result:{revision_id:args.revision_id,applied,...(applied?{state,version:Number(args.version)+1}:{}),
      next:'Check the current version and prior handoffs with mango.flows.report.'}}
  },
})
