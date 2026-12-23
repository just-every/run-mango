import { answerFor, type AnswerEntry, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { catalogInWords } from '../campaigns/catalog-notes'
import { showMarks } from './card-text'
import { readMoment, type SenderCheckEnd } from '../sender-verification/check-end'

/** What a held request adds to its answer. Kept for one request, like the reads that wait for approval. */
export type HeldNote = (note: string | undefined) => void
const senderBlockers = ['message.email-sender', 'sender_evidence_missing']
const cardLine = 'Sender check: '

/** Whether work that can go out until `until` outlasts an owner's check with a known end. */
const outlasts = (check: SenderCheckEnd, until: number) => !!check.ends_at && until > Date.parse(check.ends_at)

/** Says plainly when an issue goes out after the check ends. A warning only: scheduling stays allowed. */
export function issueWarning(check: SenderCheckEnd, scheduledAt: string, sendBy: string, scheduled = false) {
  const { ends_at, renew_url } = check
  if (!ends_at || !outlasts(check, Date.parse(sendBy))) return null
  // One clock for the whole sentence, the newsletter's, whatever zone the issue was timed in.
  const [end, due, close] = [ends_at, scheduledAt, sendBy].map(at => readMoment(at, check.time_zone))
  if (check.in_force === false) return `The owner’s sender check ended at ${end}. This issue is not scheduled or sent until an owner renews it at ${renew_url}.`
  const allowed = scheduled ? 'It is scheduled, but' : 'It can be scheduled, but'
  return Date.parse(scheduledAt) >= Date.parse(ends_at)
    ? `This issue is due at ${due}, after the owner’s sender check ends at ${end}. ${allowed} it will not be sent unless an owner renews the check at ${renew_url} first, and before the send window closes at ${close}.`
    : `This issue is due at ${due} and can go out until ${close}, but the owner’s sender check ends at ${end}. ${allowed} any email not handed over by then is not sent unless an owner renews the check at ${renew_url} before the send window closes.`
}

export function flowWarning(check: SenderCheckEnd, until: number) {
  if (!check.ends_at || !outlasts(check, until)) return null
  const end = readMoment(check.ends_at, check.time_zone)
  return check.in_force === false
    ? `The owner’s sender check ended at ${end}. This flow cannot be activated and sends nothing until an owner renews it at ${check.renew_url}.`
    : `This flow can send after the owner’s sender check ends at ${end}. An email due after that is not sent unless an owner renews the check at ${check.renew_url} before that email’s send window closes.`
}

/** For work the sender check stopped: what did not happen, why, and what to do. */
export function senderBlocked(check: SenderCheckEnd, blockers: string[], ctx: ToolContext, again: string) {
  const lapsed = check.ends_at && Date.parse(check.ends_at) <= ctx.now()
  if (!blockers.some(blocker => senderBlockers.includes(blocker)) && !lapsed) return null
  // The stored check still counts, so the provider or DNS could not be read or did not pass a moment ago.
  // With Run Edit Run there is no owner's check to renew, so its answer is never false.
  if (check.in_force !== false) return `Nothing was scheduled or sent. ${check.says} The mail provider or DNS records could not be confirmed for this request. Read mango.setup.status for what to ask the owner. ${again}`
  return `Nothing was scheduled or sent. ${check.says}${lapsed && ctx.approvers.length ? ' The approval came after that.' : ''} `
    + `Ask an owner to do a new check at ${check.renew_url}. ${again}`
}

/** What the held answer tells the agent about a yes that comes too late. */
export function heldNote(check: SenderCheckEnd, until: number) {
  if (check.in_force === false) return `${check.says} A yes schedules nothing unless an owner does a new check at ${check.renew_url} first.`
  if (!outlasts(check, until)) return undefined
  return `The owner’s sender check ends at ${check.ends_at}. If the yes comes after that, nothing is scheduled or sent unless an owner renews the check at ${check.renew_url} first. Work approved in time is also not sent after that moment without a renewal.`
}

/** The lines starting with `start` on the card of the request that waits or was approved, or null before it is held.
 * The yes and the owner's Today both build the card again, and both must repeat what was shown. Only for wording: the
 * facts behind a line must be bound by the request's own arguments, such as its review_digest. */
async function shownLines(ctx: ToolContext, start: string) {
  const card = await ctx.db.prepare(`SELECT (SELECT json_group_array(item.value) FROM json_each(a.saved,'$.summary.items') item
      WHERE substr(item.value,1,?)=?) lines FROM agent_door_approvals a WHERE json_extract(a.saved,'$.decision_id')=?`)
    .bind(start.length, start, ctx.operationId).first<{ lines: string }>()
  return card ? JSON.parse(card.lines) as string[] : ctx.approvers.length ? [] : null
}

/** A line whose words may change between the request and the yes, with the update of Mango or with a setting such as
 * the newsletter's zone. A held call repeats what was shown, so new words never void a yes to the same facts. */
export const cardLines = async (ctx: ToolContext, start: string, line: string | null) =>
  await shownLines(ctx, start) ?? (line === null ? [] : [start + showMarks(line)])

/** A card in the words it was shown with, when a request held before marks were named or products from the shop were put
 * in words differs from it in nothing else. So its yes still counts. */
export async function asShown<T extends { text?: string; items: string[] }>(ctx: ToolContext, card: T): Promise<T> {
  const saved = await ctx.db.prepare(`SELECT json_object('text',json_extract(saved,'$.summary.text'),'items',json(json_extract(saved,'$.summary.items'))) card
    FROM agent_door_approvals WHERE json_extract(saved,'$.decision_id')=?`).bind(ctx.operationId).first<{ card: string }>()
  if (!saved) return card
  const shown = JSON.parse(saved.card) as { text: string | null; items: string[] | null }
  const marked = shown.text === null ? null : showMarks(shown.text)
  return { ...card, ...(marked !== null && [marked, catalogInWords(marked)].includes(card.text ?? '') ? { text: shown.text } : {}),
    items: card.items.map((line, i) => shown.items?.[i] !== undefined && showMarks(shown.items[i]) === line ? shown.items[i] : line) }
}

/** The line a person reads where they press yes. It stays true after a renewal. What they were shown must
 * match when their yes runs, so a held call repeats the saved line: a renewed check, or a request
 * held before this line existed, does not void the yes. */
export async function cardWarning(ctx: ToolContext, check: () => Promise<SenderCheckEnd>, until: number): Promise<string[]> {
  const shown = await shownLines(ctx, cardLine)
  if (shown) return shown
  const current = await check()
  if (current.in_force === false) return [`${cardLine}when this was requested, no check was in force${current.ends_at ? `. The last one ended at ${current.ends_at}` : ''}. `
    + `Until an owner does a new check at ${current.renew_url}, a yes starts nothing and no email is sent.`]
  if (!outlasts(current, until)) return []
  return [`${cardLine}when this was requested, the owner’s check was due to end at ${current.ends_at}. `
    + `After that moment a yes starts nothing and no email is sent, unless an owner renews the check first at ${current.renew_url}.`]
}

/** The door's own words for a held request, with the note after them. */
export const heldAnswers = (note: () => string | undefined): Record<string, AnswerEntry> => ({
  approval_required(fields) {
    const answer = answerFor('approval_required', fields)!, held = fields.url ? note() : undefined
    return held ? { ...answer, message: `${answer.message} ${held}` } : answer
  },
})

/** The current protocol answers a held request without text, so the note travels beside the approval. */
export async function withHeldNote(response: Response, note: string | undefined) {
  if (!note || !response.headers.get('content-type')?.includes('application/json')) return response
  const body = await response.clone().json<{ result?: { resultType?: string; _meta?: Record<string, unknown> } }>()
  if (body.result?.resultType !== 'input_required') return response
  body.result._meta = { ...body.result._meta, 'com.run-mango/sender-check': note }
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  return new Response(JSON.stringify(body), { status: response.status, headers })
}
