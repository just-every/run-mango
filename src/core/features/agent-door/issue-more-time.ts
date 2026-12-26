import { ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { extendableCopy, nextLetter } from '../lifecycle/late-copies'
import { localWords } from '../lifecycle/send-window'
import { cardText } from './card-text'
import { catalogInWords } from '../campaigns/catalog-notes'
import { nativeBatch } from './native-batch'
import type { NewsletterDesk } from './newsletter-desk.ts'
import { asShown, cardLines } from './sender-check'

type Waiting = { step: string; zone: string; ends: number; saved: number; audience: string | null; digest: string | null; own: number; readers: number; waiting: number }

/** A letter that is already approved and asks for a later send-by time, for the copies that still wait. */
export async function moreTime(work: NewsletterDesk, args: Record<string, unknown>, ctx: ToolContext) {
  const campaignId = args.campaign_id as string, revisionId = args.revision_id as string, sendBy = Date.parse(args.send_by as string)
  const page = work.scheduledUrl(campaignId), refused = (reason: string) => new ToolRefusal('invalid_arguments', reason, { field: 'send_by', reason })
  if (!Number.isFinite(sendBy)) throw refused('send_by is not a time. Copy it from still_open.send_by_too_early in mango.newsletter.report.')
  const letter = await ctx.db.prepare(`SELECT s.id step,s.timezone zone,COALESCE(s.dispatch_until,s.send_by_at) ends,v.updated_at saved,v.draft_audience_id audience,v.content_digest digest,
      EXISTS(SELECT 1 FROM campaign_approval_requests ar JOIN agent_door_audit d ON ar.idempotency_key='agent-schedule:'||d.id
        WHERE ar.revision_id=v.id AND d.agent=? AND json_extract(d.row,'$.tool')='mango.issues.schedule') own,
      (SELECT count(*) FROM recipient_steps r WHERE r.step_id=s.id) readers,
      (SELECT count(*) FROM recipient_steps r WHERE r.step_id=s.id AND ${extendableCopy}) waiting
    FROM campaigns c JOIN campaign_revisions v ON v.id=c.active_revision_id JOIN campaign_steps s ON s.revision_id=v.id AND s.channel='email'
    WHERE c.id=? AND v.id=? AND v.state='approved' AND c.state IN ('scheduled','dispatching','paused')`)
    .bind(ctx.agent.id, ctx.now(), sendBy, campaignId, revisionId).first<Waiting>()
  if (!letter) throw refused('send_by gives a letter that is already scheduled more time. This one is not scheduled. Leave send_by out to schedule a draft.')
  if (!letter.own) throw refused(`Only the agent that scheduled a letter with mango.issues.schedule can ask for more time for it. Give the owner ${page}.`)
  if (letter.saved !== args.saved_at || letter.audience !== args.audience_id || letter.digest !== args.review_digest) throw new ToolRefusal('approval_evidence_changed',
    'These arguments do not belong to the letter that is scheduled now. Nothing was changed. Read mango.newsletter.report again.')
  if (sendBy <= letter.ends) throw refused(`The letter may already go out until ${new Date(letter.ends).toISOString()}. Nothing was changed.`)
  if (!letter.waiting) throw refused('No copy of this letter waits any more that this time could still reach. Nothing was changed. Read mango.newsletter.report for who got it.')
  const until = localWords(sendBy, letter.zone)
  return {
    /** Everybody the letter was approved for: the same size as when it was scheduled, and unchanged while copies leave. */
    readers: letter.readers,
    summary: async (ctx: ToolContext) => {
      const { revision } = (await work.repository.readRevisionSnapshot(campaignId, revisionId))!, text = cardText(revision.emailText, revision.physicalAddress)
      return asShown(ctx, {
        target: { id: revisionId, name: 'More time for a newsletter email' },
        recipients: ['Readers who still wait for a newsletter email you already approved'],
        ...(text.trim() ? { text: catalogInWords(text) } : {}),
        items: [page, ...await cardLines(ctx, 'Subject: ', revision.emailSubject),
          ...await cardLines(ctx, 'Still waiting: ', `${letter.waiting} of ${letter.readers} copies, when this was asked`),
          ...await cardLines(ctx, 'Send until ', `${until} instead of ${localWords(letter.ends, letter.zone)}`),
          ...await cardLines(ctx, 'Next letter: ', await nextLetter(ctx.db, letter.step, ctx.now(), sendBy)),
          'Only the send-by time changes. The text and the readers stay as approved, and nobody gets a second copy.', `Review ${args.review_digest}`],
      })
    },
    // The write belongs to the call that runs, not to the one that was classified.
    async run(ctx: ToolContext, { id, decision }: { id: string; decision: string }) {
      const facts = { campaign_id: campaignId, revision_id: revisionId, send_by: new Date(sendBy).toISOString() }
      const held = (blocker: string, next: string) => ({ result: { ...facts, more_time: false, state: 'held', blockers: [blocker], next } })
      const restriction = await work.scheduleRestriction(campaignId)
      if (restriction) return held(restriction.check, `${restriction.says} Give them ${page}.`)
      // A review after the fact cannot hold just these copies back until somebody marks it.
      if (decision === 'review') return held('needs_owner_yes', `Company policy wants a person to look first. Give the owner ${page}, where they can allow this time.`)
      const result = await work.approval.allowLaterSendBy({ campaignId, revisionId, stepId: letter.step, sendBy, operatorId: ctx.person.id, idempotencyKey: `agent-more-time:${id}`,
        agent: { batch: nativeBatch(ctx), id: ctx.agent.id, name: ctx.agent.name, executionId: id, approvedBy: ctx.approvers.map(person => person.id) } })
      if (result.kind !== 'allowed') throw new ToolRefusal('approval_evidence_changed', 'The letter or its authority changed meanwhile. Nothing was changed. Read mango.newsletter.report again.')
      return { result: { ...facts, more_time: true, state: 'scheduled', copies: result.copies, operation_id: ctx.operationId, decision,
        next: 'Only the send-by time changed. Check mango.newsletter.report with campaign_id for outcomes and follow still_open.look_again_at.' } }
    },
  }
}
