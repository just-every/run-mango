import { defineTool, ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import type { Platform } from '@/core/shared/platform'
import { publishLanding, unpublishLanding } from '../audience/landing-pages/publication'
import { changed, formExecution, formId, formPage, formTarget, list, ownedForm, revisionId } from './form-record'
import type { NewsletterDesk } from './newsletter-desk'
import { reviewForm } from './form-review'
import { publicationImage } from './form-image'
import { cardLines } from './sender-check'

const reference = { list, form_id: formId, revision_id: revisionId }
const live = (id: string) => ({ class: 'live' as const, facts: { measure: 1, service: 'signup:' + id } })

async function selection(platform: Platform, ctx: ToolContext, args: Record<string, unknown>) {
  const form = await ownedForm(ctx,args)
  if (form.id !== args.revision_id) throw changed()
  const review = await reviewForm(platform,ctx,form)
  if (review.blockers.length) throw new ToolRefusal('approval_evidence_changed',
    'This revision cannot be published now. ' + review.blocker_details.map(item => item.says).join(' '),
    { next: 'Clear what the message names, then read mango.forms.review for a fresh review_digest. Repeating this request changes nothing.' })
  if (review.review_digest !== args.review_digest) throw changed()
  return { form, review }
}

const exactPage = (id: string, at: number) => ({ sql: 'id=? AND published_at=?', values: [id,at] })

export const formPublish = (platform: Platform, desk: () => NewsletterDesk) => defineTool({
  name: 'mango.forms.publish', title: 'Publish the reviewed signup revision',
  description: 'Activate one public newsletter form. Copy form_id, list, revision_id and review_digest from mango.forms.review. '
    + 'Check policy and the returned URL. Each accepted signup can request confirmation mail under existing provider limits and costs.',
  scope: 'forms:publish', readOnly: false, classes: ['commitment','external','live'],
  clauses: ['FORM-001','FORM-004','SURFACE-002','SURFACE-005','SURFACE-006'],
  inputSchema: { type: 'object', properties: { ...reference, review_digest: { type: 'string', pattern: '^[a-f0-9]{64}$' } },
    required: [...Object.keys(reference),'review_digest'], additionalProperties: false },
  outputSchema: {type:'object'}, target: formTarget,
  async classify(args,ctx,completed) {
    if (completed) return [...completed]
    const { form } = await selection(platform,ctx,args)
    return [
      { class: 'commitment', facts: { measure: 0, currency: 'USD', counterparty: 'public' } },
      { class: 'external', facts: { measure: 1, counterparty: 'public' } },
      live(form.form_id),
    ]
  },
  async summary(args,ctx) {
    const { review } = await selection(platform,ctx,args)
    return { target: { id: review.revision_id, name: review.title }, items: [
      review.proposed_url, review.description, review.action, review.privacy_url,
      // The page under /agents shows this exact picture (approval-page.ts). A request saved by 0.5.44 has the first wording.
      ...await cardLines(ctx, 'Image ' + review.image_sha256, null), ...await cardLines(ctx, 'Picture ' + review.image_sha256, ', the one the signup page will show'),
      review.consent_text, review.frequency, 'Newsletter double opt-in. Visitor confirmations can incur mail costs.',
      'Review ' + review.review_digest,
    ] }
  },
  async run(args,ctx) {
    const { form, review } = await selection(platform,ctx,args)
    const { id, guard, decision, reviewers } = await formExecution(ctx,platform,'publish',form.id)
    if (decision === 'review' && !await desk().canReview(ctx,JSON.parse(reviewers ?? '[]'))) {
      throw new ToolRefusal('invalid_arguments','Ask the Business to designate a reviewer who can act at /agents.')
    }
    const page = formPage(form)
    const image = await publicationImage(platform,page.imageSha256,form.image_base64,ctx.agent.id)
    const sender = platform.config.mailSender
    const now = Math.max(ctx.now(),(form.published_at ?? 0) + 1)
    const saved = await publishLanding(ctx.db,page,{
      id: form.form_id, now, previous: form.published_at ?? undefined, revision: form.id,
      actor: { type:'agent', id:ctx.agent.id }, download:false,
      guard: {
        sql: `${guard.sql}
          AND EXISTS(SELECT 1 FROM signup_form_revisions f WHERE id=? AND page_json=? AND published_at IS NULL
            AND version=(SELECT max(version) FROM signup_form_revisions WHERE form_id=f.form_id))
          AND (SELECT published_at FROM signup_landing_pages WHERE id=?) IS ?
          AND COALESCE((SELECT frequency_disclosure FROM signup_settings WHERE id='newsletter'),'Occasional newsletters')=?
          AND NOT EXISTS(SELECT 1 FROM sender_settings WHERE id='business'
            AND (display_name<>? OR from_email<>? OR reply_to_email<>? OR physical_address<>?))`,
        values: [...guard.values,form.id,form.page_json,form.form_id,form.published_at,review.frequency,
          sender.displayName,sender.fromEmail,sender.replyToEmail,sender.physicalAddress],
      },
      after: [
        ctx.db.prepare(`UPDATE signup_form_revisions SET published_at=?,decision_id=?,image_base64=NULL
          WHERE id=? AND changes()=1`).bind(now,id,form.id),
        ...image,
      ],
    })
    if (!saved) throw changed()
    return { result: { form_id:form.form_id, revision_id:form.id, list:'newsletter', published_at:now, public_url:review.proposed_url,
      next:'Check mango.forms.review and GET the public URL before sharing it. A receipt describes this publication only.' },
      undo: { form:form.form_id, slug:form.slug, at:now } }
  },
  async undo(saved,ctx) {
    const { form, slug, at } = saved as { form:string; slug:string; at:number }
    if (!await unpublishLanding(ctx.db,slug,{type:'operator',id:ctx.person.id},exactPage(form,at))) {
      throw new ToolRefusal('undo_unavailable','This exact publication is no longer active. Check the current page in Audience.')
    }
  },
})

export const formUnpublish = (platform: Platform) => defineTool({
  name: 'mango.forms.unpublish', title: 'Retire your public newsletter page',
  description: 'Remove your exact published form. Use published_revision_id from mango.forms.review as revision_id. '
    + 'Keeps its slug closed, consent evidence, counts and shared media. Cannot recall confirmation mail.',
  scope: 'forms:unpublish', readOnly: false, classes: ['live'], clauses: ['FORM-004','SURFACE-006'],
  inputSchema: { type:'object', properties:reference, required:Object.keys(reference), additionalProperties:false },
  outputSchema: {type:'object'}, target:formTarget,
  async classify(args,ctx,completed) {
    if (completed) return [...completed]
    const form = await ownedForm(ctx,args)
    if (form.unpublished_at !== null || form.published_revision !== args.revision_id) throw changed()
    return [live(form.form_id)]
  },
  async summary(args,ctx) {
    const form = await ownedForm(ctx,args)
    return {target:{id:String(args.revision_id),name:'Retire newsletter signup page'}, items:[ctx.origin + '/join/' + form.slug]}
  },
  async run(args,ctx) {
    const form = await ownedForm(ctx,args)
    if (!form.published_revision || form.published_revision !== args.revision_id || !form.published_at) throw changed()
    const { guard } = await formExecution(ctx,platform,'unpublish',form.published_revision)
    const page = exactPage(form.form_id,form.published_at)
    if (!await unpublishLanding(ctx.db,form.slug,{type:'agent',id:ctx.agent.id},{
      sql: page.sql + ' AND ' + guard.sql, values: [...page.values,...guard.values],
    })) throw changed()
    return { result: { list:'newsletter', form_id:form.form_id, revision_id:form.published_revision,
      state:'retired', public_url:null } }
  },
})
