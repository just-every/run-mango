import { defineTool, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { sameForEveryAddress } from './list-knowledge'
import type { Platform } from '@/core/shared/platform'
import { sha256 } from '@/core/shared/ids'
import type { MoveOutcome } from '../audience/address-change'
import { companyMailRelay } from '../company-mail/connection'
import { takeStops } from '../company-stops/take'
import { settleSignupFailure } from '../audience/confirmation-resume'
import { domainSpellings } from '../audience/import-address'
import { emailRestrictions, rejoinedSql } from '../audience/reader-standing'
import { admitSignup, refundSignup } from '../audience/signup-admission'
import { signupCapacity } from '../audience/signup-capacity'
import { dailyConfirmationKey } from '../audience/signup-security'
import { loadSignupDescription } from '../audience/signup-routes'
import { confirmationMail, signupPage } from '../audience/confirmation-mail'
import { preferenceDay } from '../audience/preference-options'
import { resolveRecurringLocalInstant } from '../lifecycle/schedule'
import { readMoment } from '../sender-verification/check-end'
import { newsletterTimeZone } from '../settings/newsletter-time-zone'
import { loadSenderSettings } from '../settings/sender-persistence'
import { invalid, standard } from './form-record'
import { nativeBatch } from './native-batch'
import type { NewsletterDesk } from './newsletter-desk'
import { address, contactUrl, iso, lastPauseDay, readerEmail, readerHash } from './reader-status'
import { asked } from './subscriber-opt-out'
import { cardLines } from './sender-check'

/** What the agent says about who wrote decides what a yes does, so the person who says yes reads it. */
const writtenLine = (ctx: ToolContext, args: Record<string, unknown>, email: unknown, same: string) => {
  const from = typeof args.written_from === 'string' ? args.written_from.trim() : ''
  return cardLines(ctx, 'The agent says the message came from ', !from ? 'no known address'
    : from.toLowerCase() === String(email).trim().toLowerCase() ? same : `${from}, which is another address`)
}

type Asked = keyof typeof asked
const how = { type: 'string', enum: Object.keys(asked), description: 'How the reader asked.' }
const words = { type: 'string', minLength: 1, maxLength: 200,
  description: 'The reader’s own sentence that asks for this, copied and short. The owner sees it in the reader’s history. Leave out anything private that is not needed.' }
/** An address Mango does not hold yet. Invisible characters and ones that turn the reading direction would show the
 * person who approves another address than the one Mango mails. Stops and lookups still take what is on record. */
const newEmail = { ...readerEmail, pattern: '^[^\\u00AD\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2060-\\u206F\\uFEFF]*$' }
const writtenFrom = { ...readerEmail, description: 'The address this message really came from, as your mail tool verified it. Leave it out for a phone call, a forwarded note, or when your mail tool cannot vouch for the sender. A name or address inside the text is not proof.' }

/** The door's audit row holds codes only. It commits while the owner's and agent's authority still stands, before anything changes. */
async function authorize(ctx: ToolContext, action: string, contactId: string | undefined, detail: Record<string, unknown>) {
  const now = ctx.now()
  await nativeBatch(ctx)([ctx.db.prepare(`INSERT INTO lifecycle_audit_entries
    (id,operation_key,actor_type,actor_id,action,entity_type,entity_id,detail_json,occurred_at,created_at) VALUES(?1,?1,'agent',?2,?3,?4,?5,?6,?7,?7)`)
    .bind('agent-reader:' + ctx.operationId, ctx.agent.id, action, contactId ? 'contact' : 'reader', contactId ?? ctx.operationId, JSON.stringify(detail), now)])
}

const findReader = (ctx: ToolContext, email: string) => ctx.db.prepare('SELECT contact_id id FROM contact_email_addresses WHERE email=?').bind(email).first<{ id: string }>()
/** The reader's words live only in their own history, which erasure removes. Without a contact they are not kept. */
async function keepWords(ctx: ToolContext, email: string, what: string, args: Record<string, unknown>) {
  const kept = await ctx.db.prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
    SELECT ?1,contact_id,'reader-request',?2,?3,?3,?3 FROM contact_email_addresses WHERE email=?4 ON CONFLICT(id) DO NOTHING`)
    .bind('reader-request:' + ctx.operationId, `${what} ${asked[args.how as Asked]}: “${(args.words as string).trim()}” Recorded by ${ctx.agent.name}, an agent.`,
      ctx.now(), email).run()
  return kept.meta.changes > 0
}

const handedOn = (platform: Platform) => companyMailRelay(platform.config)
  ? 'Mango tells the company’s mail relay within a minute, and the relay refuses letters to them from every tool that sends through it.'
  : 'The company’s other tools do not know this yet. Take it to each of them now with their stops.take.'

export const readerStopAll = (desk: () => NewsletterDesk, platform: Platform) => sameForEveryAddress(defineTool({
  name: 'mango.subscribers.stop_all',
  title: 'Record "never write to me again"',
  description: 'Use when a reader tells the whole company to stop: "never write to me again, you or anyone". It ends the newsletter, every other marketing message and text message from Mango to all addresses Mango knows for that reader, '
    + 'and hands the wish on to the company’s other tools: through the company’s mail relay where there is one, else you carry it there with mango.stops.read and their stops.take. It works for an address Mango does not know and survives erasure. '
    + 'For "unsubscribe me from the newsletter" use mango.subscribers.unsubscribe. It cannot be undone here: only the reader can join again. '
    + 'For a stop that another tool received, use mango.stops.take. For one the reader sent earlier, pass its asked_at. If the reader confirmed a new subscription after that moment, the subscription stays and the answer says so.',
  scope: 'subscribers:write',
  readOnly: false,
  classes: ['standard'],
  clauses: ['CONT-004', 'CONT-008', 'CONT-013', 'CONT-027'],
  inputSchema: { type: 'object', properties: {
    email: { ...readerEmail, description: 'The address that must not be written to again.' }, how, words,
    asked_at: { type: 'string', format: 'date-time', description: 'When the reader asked, if that was earlier than now.' },
  }, required: ['email', 'how', 'words'], additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: standard,
  summary: args => ({ target: { name: 'Never write again to', email: args.email as string },
    items: [asked[args.how as Asked], 'Approving ends all marketing to every address and phone number Mango has for this reader', ...(args.asked_at ? [`Asked for at ${args.asked_at}`] : [])] }),
  async run(args, ctx) {
    const email = await address(ctx.db, args.email), now = ctx.now(), at = args.asked_at === undefined ? now : Date.parse(args.asked_at as string)
    if (!Number.isFinite(at) || at > now + 60_000 || at < Date.UTC(2000, 0)) throw invalid('Pass asked_at as a past UTC time such as 2026-01-31T09:00:00Z.')
    const { audienceService } = desk().services, reader = await findReader(ctx, email)
    const [emails, phones] = reader ? (await ctx.db.batch<{ value: string }>([
      ctx.db.prepare('SELECT email value FROM contact_email_addresses WHERE contact_id=?').bind(reader.id),
      ctx.db.prepare('SELECT phone_e164 value FROM contact_phones WHERE contact_id=?').bind(reader.id),
    ])).map(result => result.results.map(row => row.value)) : [[email], []]
    const newer = await ctx.db.prepare(`SELECT 1 FROM json_each(?1) j WHERE ${rejoinedSql('j.value', '?2')}`).bind(JSON.stringify(emails.flatMap(domainSpellings)), at).first()
    await authorize(ctx, 'contact.never-write-recorded', reader?.id, { how: args.how, asked_at: at, newer_permission: Boolean(newer) })
    // An address Mango did not know is kept with its stop, so the company's other tools can be told. The person's words are not.
    if (!reader) await takeStops(ctx.db, platform.config.contactHashSalt, now, [{ email, at: new Date(at).toISOString(), said_to: `Mango. ${asked[args.how as Asked]}` }], statements => ctx.db.batch(statements))
    // The wish itself comes first, so a retry after an interruption finds it and finishes the rest.
    await ctx.db.batch(await Promise.all([...new Set(emails.flatMap(domainSpellings))].map(async (value, index) => ctx.db.prepare(`INSERT INTO reader_stops(destination_hash,id,asked_at,recorded_at,asked_how,recorded_by)
      VALUES(?,?,?,?,?,?) ON CONFLICT(destination_hash) DO UPDATE SET asked_at=excluded.asked_at,recorded_at=excluded.recorded_at,asked_how=excluded.asked_how,recorded_by=excluded.recorded_by
      WHERE excluded.asked_at>reader_stops.asked_at`).bind(await readerHash(platform, value), `${ctx.operationId}_${index}`, at, now, args.how as string, ctx.agent.id))))
    if (!newer) for (const [channel, destinations] of [['email', emails], ['sms', phones]] as const) {
      for (const [index, destination] of destinations.entries()) await audienceService.recordChannelOptOut({ destination, channel, reason: 'operator-recorded-opt-out',
        detail: 'The reader asked the company never to write again. Recorded by an agent.', occurredAt: new Date(at), stableId: `reader-stop:${ctx.operationId}:${channel}:${index}` })
    }
    const kept = reader ? await keepWords(ctx, email, 'Never write again.', args) : false
    return { result: newer
      ? { status: 'newer_permission_kept', asked_at: new Date(at).toISOString(), words_kept: kept,
          note: 'The earlier wish is recorded, but the reader confirmed a new subscription after it. Mango left that in place. If they want it to end too, ask them, then call again without asked_at.' }
      : { status: 'stopped', how_far: 'everything', asked_at: new Date(at).toISOString(), words_kept: kept,
          note: 'Mango sends this person no more marketing by email or text. Mail already handed to the provider cannot be called back. ' + handedOn(platform) } }
  },
}), (args, ctx) => args.asked_at === undefined
  ? { status: 'stopped', how_far: 'everything', asked_at: new Date(ctx.now()).toISOString(),
      note: 'Mango sends this address no more marketing by email or text. ' + handedOn(platform) }
  : { status: 'recorded', asked_at: new Date(Date.parse(args.asked_at as string)).toISOString(),
      note: 'Mango recorded the wish. It ends all marketing to this address, unless the reader confirmed a new subscription after asked_at. ' + handedOn(platform) })

export const readerSignup = (desk: () => NewsletterDesk, platform: Platform) => sameForEveryAddress(defineTool({
  name: 'mango.subscribers.signup',
  title: 'Start a sign-up a reader asked for',
  description: 'Use when somebody writes "please sign me up". Mango mails the address its ordinary confirmation. Nobody is subscribed until they press the link in it, so tell the reader to look for that mail. '
    + 'With subscribers:read, read mango.subscribers.status first. If it shows said_stop, do not call this: Mango mails nobody who left, so an owner would be asked for nothing. Send the reader the signup_url that status gives. There they can join again themselves. '
    + 'Never use it for somebody who did not ask, for a list of addresses, or for a person who asks on behalf of another.',
  scope: 'subscribers:write',
  readOnly: false,
  classes: ['external'],
  clauses: ['FORM-001', 'FORM-004', 'CONT-008'],
  inputSchema: { type: 'object', properties: {
    email: { ...newEmail, description: 'The address that asked to be signed up. Not one whose status shows said_stop: that reader joins again at signup_url.' }, how, words,
    came_from: { type: 'string', minLength: 1, maxLength: 100, description: 'Where the request came from, for the consent record, such as "reply to the March issue" or "support inbox".' },
    name: { type: 'string', minLength: 1, maxLength: 200, description: 'The reader’s name, only if they gave it for this.' },
  }, required: ['email', 'how', 'words', 'came_from'], additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'external', facts: { measure: 1, counterparty: 'new' } }],
  standing: { words: { 'mango.signup-confirmation': 'Agents may mail a sign-up confirmation to somebody who asked to join. Nobody is subscribed until they press its link.' }, kind: () => 'mango.signup-confirmation' },
  summary: args => ({ target: { name: 'Mail a sign-up confirmation to', email: args.email as string },
    // A review keeps this summary after an erasure, with only addresses and names taken out. So the reader's own words stay off it.
    items: [asked[args.how as Asked], `Came from: ${(args.came_from as string).trim()}`, 'The person is subscribed only after pressing the link in that mail'] }),
  async run(args, ctx) {
    const email = await address(ctx.db, args.email), { audienceService } = desk().services, form = await signupPage(platform)
    const answer = (status: string, note: string, more = {}) => ({ result: { status, subscribed: status === 'already_subscribed', ...more, note, as_of: iso(ctx.now()) } })
    const reader = await findReader(ctx, email), restrictions = await emailRestrictions(ctx.db, value => readerHash(platform, value), email)
    const current = await ctx.db.prepare(`SELECT c.email_status contact,a.channel_status address FROM contact_email_addresses a JOIN contacts c ON c.id=a.contact_id WHERE a.email=?`)
      .bind(email).first<{ contact: string; address: string }>()
    if (restrictions.some(row => row.kind === 'stop') || current?.contact === 'unsubscribed') return answer('said_stop',
      'This person asked the company to stop earlier, so Mango does not mail them, not even a confirmation. mango.subscribers.status says where and when. If they changed their mind, send them signup_url. Only they can join again.', form)
    if (restrictions.length || current?.contact === 'suppressed') return answer('mail_not_possible',
      'Mail to this address failed before or was blocked. Ask the reader for another address, or the owner to look at the reader’s page.', reader ? { contact_url: contactUrl(platform, reader.id) } : {})
    if (current?.contact === 'subscribed') return current.address === 'subscribed'
      ? answer('already_subscribed', 'This address already gets the newsletter. Read mango.subscribers.status if issues do not arrive.')
      : answer('known_at_another_address', 'Mango knows this address as an earlier one of a reader who now gets the newsletter elsewhere. To move back, use mango.subscribers.move_address.')
    const mail = await confirmationMail(platform)
    if (mail.byForm) return answer('reader_must_use_form', 'This installation mails a confirmation only after the reader’s own check on the signup page. Send them signup_url.', form)
    if (mail.ask_owner) return answer('mail_not_ready', 'Nothing was sent. Tell the reader the sign-up is not finished.', { ask_owner: mail.ask_owner })
    const salt = platform.config.contactHashSalt, destinationHash = await sha256(`${salt}:signup-email:${email}`)
    const open = await ctx.db.prepare(`SELECT r.status FROM audience_signup_requests r JOIN consent_confirmations p ON p.consent_evidence_id=r.id
      WHERE r.destination_hash=? AND r.status NOT IN ('unsent') AND p.confirmed_at IS NULL AND p.expires_at>? ORDER BY r.created_at DESC LIMIT 1`).bind(destinationHash, ctx.now()).first<{ status: string }>()
    if (open) return answer(open.status === 'failed' ? 'confirmation_unclear' : open.status === 'deferred' ? 'confirmation_waiting' : 'confirmation_already_accepted', open.status === 'failed'
      ? 'An earlier confirmation may or may not have arrived. Mango does not send it twice. If the reader has nothing in their inbox or spam, send them signup_url.'
      : 'A confirmation is already on its way or in the reader’s inbox. Ask them to look in spam. Mango does not send a second one.', form)
    await authorize(ctx, 'contact.signup-requested', reader?.id, { how: args.how })
    const capacity = await signupCapacity(ctx.db), id = `reader-request_${ctx.operationId}`
    const admitted = await admitSignup(ctx.db, { id, destinationHash, destinationCounterKey: await dailyConfirmationKey(salt, email), networkKey: await sha256(`${salt}:signup:${ctx.agent.id}`), kiosk: false, challenged: false, confirmation: true, levels: capacity.levels })
    if (admitted.kind !== 'accepted') return answer('too_many_confirmations', 'Mango’s limit on confirmations is reached. Nothing was sent. Try again in an hour, or send the reader signup_url.', form)
    const description = await loadSignupDescription(platform), sender = (await loadSenderSettings(platform)).displayName, now = new Date(admitted.now)
    let status = 'confirmation_accepted'
    try {
      const captured = await audienceService.capturePublicSignup({ contact: { email, displayName: args.name as string | undefined }, channel: 'email', brandOrLegalSender: sender, messageCategory: 'newsletter',
        frequencyDisclosure: description.frequencyDisclosure, destinationJurisdiction: 'Not provided', captureMethod: 'reader-request',
        captureSource: `${asked[args.how as Asked]}, taken by an agent: ${(args.came_from as string).trim()}`,
        consentText: `I asked to receive email newsletters from ${sender} and confirm it here. I can unsubscribe at any time.`, consentVersion: 'reader-request-v1',
        occurredAt: now, confirmationRequired: true, idempotencyKey: id }, now)
      if (!captured) {
        await refundSignup(ctx.db, id, admitted.now, admitted.counters)
        return answer('not_started', 'The address changed while Mango looked at it. Read mango.subscribers.status, then decide again.')
      }
      const sent = Boolean(captured.confirmation)
      await ctx.db.prepare('UPDATE audience_signup_requests SET status=? WHERE id=?').bind(sent ? 'sent' : 'unsent', id).run()
      if (!sent) status = 'confirmation_not_sent'
    } catch (error) {
      const outcome = await settleSignupFailure(ctx.db, id, error)
      status = outcome === 'waiting' ? 'confirmation_waiting' : outcome === 'uncertain' ? 'confirmation_unclear' : 'confirmation_not_sent'
    }
    await keepWords(ctx, email, 'Sign-up.', args)
    return answer(status, { confirmation_accepted: 'The mail provider took the confirmation. The person is not subscribed until they press its link. It works for 30 days. This answer stays as it was at as_of. mango.subscribers.status says whether they pressed it.',
      confirmation_waiting: 'The confirmation waits for the sending pace and leaves by itself within a day. The person is not subscribed yet.',
      confirmation_unclear: 'The confirmation may or may not have arrived. Mango does not send it twice. If nothing comes, send the reader signup_url.',
      confirmation_not_sent: 'The confirmation was refused and not sent. Send the reader signup_url, or ask the owner to check mail.' }[status]!, form)
  },
}), async () => {
  const [mail, form] = await Promise.all([confirmationMail(platform), signupPage(platform)])
  return mail.byForm ? { status: 'reader_must_use_form', subscribed: null, ...form, note: 'This installation mails a confirmation only after the reader’s own check on the signup page. Send them signup_url.' }
    : mail.ask_owner ? { status: 'mail_not_ready', subscribed: null, ask_owner: mail.ask_owner, note: 'Nothing was mailed. Do not tell the reader they are signed up.' }
      : { status: 'taken', subscribed: null, ...form, note: 'Mango mails a new address one confirmation, and nobody is subscribed before they press its link. It mails nobody who left or is already on the list. Tell the reader to look for that mail and to use signup_url if none comes.' }
})

const moves: Record<MoveOutcome, string> = {
  not_on_list: 'Mango does not know the old address, so there is nothing to move. Ask which address the newsletter goes to, or start a sign-up for the new one if they want that.',
  same_address: 'Both addresses are the same.',
  already_moved: 'The reader already gets the newsletter at the new address.',
  moved: 'Done. Choices, history and paid access stayed with the reader, and issues go to the new address from now on.',
  stop_kept: 'This reader said stop. The stop now covers both addresses, and Mango mails neither, not even a confirmation. Only the reader can join again.',
  busy: 'Two records of this reader are being joined right now. Nothing was changed. Try again in a minute.',
  blocked: 'The company blocked mail to this reader, so nothing was moved. Ask the owner to look at the reader’s page.',
  new_address_said_stop: 'Whoever uses the new address asked Mango to stop. Nothing was moved or sent. Only that person can join again, at signup_url.',
  new_address_blocked: 'Mail to the new address failed before or was blocked. Nothing was moved. Ask the reader for another address.',
  refused_by_owner: 'The owner refused this move. Nothing was changed.',
  waiting_for_owner: 'Nothing has changed and nothing was mailed. The owner decides on the reader’s page. Send them contact_url and what you know.',
  waiting_for_reader: 'The confirmation went to the new address earlier. The old one stays in use until the reader presses its link. Mango does not send a second one.',
  confirmation_accepted: 'The mail provider took a confirmation for the new address. The move happens when the reader presses its link. Until then issues go to the old address. This answer stays as it was at as_of. mango.subscribers.status for the new address says whether they pressed it.',
  confirmation_waiting: 'The confirmation waits for the sending pace and leaves by itself within a day. Until the reader presses its link, issues go to the old address.',
  confirmation_unclear: 'The confirmation may or may not have arrived. Mango does not send it twice. If nothing comes, the reader can sign up at signup_url and the owner can join the two records.',
  confirmation_not_sent: 'The confirmation was not sent, and nothing was moved. Ask again later or ask the owner to check mail.',
  too_many_confirmations: 'Mango’s limit on confirmations is reached. Nothing was moved. Try again in an hour.',
  confirm_on_form: 'This installation mails a confirmation only after the reader’s own check on the signup page. Ask them to sign up there with the new address, then call this again. The owner joins the two records.',
}
const why: Record<string, string> = {
  'both-on-list': 'Both addresses are on the list already. Joining two readers cannot be undone, so the owner decides.',
  'old-address-not-proven': 'Nothing shows that the message came from the old address, and a stranger could take over a reader’s place and paid access this way.',
}

export const readerMove = (desk: () => NewsletterDesk, platform: Platform) => sameForEveryAddress(defineTool({
  name: 'mango.subscribers.move_address',
  title: 'Move a reader to a new address',
  description: 'Use when a reader has a new address. They stay the same reader: topics, pause, history and paid access come along, and a stop always does. '
    + 'Two things must be shown. The new inbox confirms: through a mail Mango sends there, or, with Run Edit Run as the only mail connection, by signing up with the new address on the sign-up page first. The old address must have written the request: pass written_from. '
    + 'Without that, or when both addresses are on the list, the owner decides and the answer gives you the page to send them. Issues keep going to the old address until it is done. '
    + 'Repeating the call shows where it stands and never sends a second mail.',
  scope: 'subscribers:write',
  readOnly: false,
  classes: ['standard', 'external'],
  clauses: ['CONT-004', 'CONT-008', 'CONT-013', 'FORM-001'],
  inputSchema: { type: 'object', properties: {
    old_email: { ...readerEmail, description: 'The address the newsletter goes to now.' }, new_email: { ...newEmail,description: 'The address it should go to.' },
    written_from: writtenFrom, how, words,
  }, required: ['old_email', 'new_email', 'how', 'words'], additionalProperties: false },
  outputSchema: { type: 'object' },
  // Without a message from an address nothing is mailed or moved: the owner decides on the reader's page. A yes before that would be asked twice.
  classify: args => args.written_from === undefined ? standard() : [{ class: 'external', facts: { measure: 1, counterparty: 'known' } }],
  standing: { words: { 'mango.address-confirmation': 'Agents may mail a confirmation to the new address of a reader who asked to move. The move waits for its link.' },
    kind: args => args.written_from === undefined ? null : 'mango.address-confirmation' },
  summary: async (args, ctx) => ({ target: { name: 'Move a reader away from', email: args.old_email as string }, recipients: [args.new_email as string],
    items: [`To ${args.new_email}`, asked[args.how as Asked], 'The new address is used only after its inbox confirms',
      ...(args.written_from && String(args.written_from).trim().toLowerCase() !== String(args.old_email).trim().toLowerCase()
        ? ['The old address did not write this. After your yes the reader’s page asks you to decide, unless the new inbox has confirmed already'] : []),
      ...await writtenLine(ctx, args, args.old_email, 'the address they move away from. Check that the message is real: after your yes, only the new inbox still has to confirm')] }),
  async run(args, ctx) {
    const from = await address(ctx.db, args.old_email, 'old_email'), to = await address(ctx.db, args.new_email, 'new_email')
    const written = args.written_from === undefined ? undefined : await address(ctx.db, args.written_from, 'written_from')
    const reader = await findReader(ctx, from), mail = await confirmationMail(platform)
    await authorize(ctx, 'contact.address-change-requested', reader?.id, { how: args.how, written_from_old_address: written === from })
    const description = await loadSignupDescription(platform), sender = (await loadSenderSettings(platform)).displayName
    const { outcome, contactId, reason } = await desk().services.audienceService.addressChanges.request({ from, to, writtenFrom: written, agent: ctx.agent.id,
      offer: { sender, frequencyDisclosure: description.frequencyDisclosure }, canMail: !mail.byForm && !mail.ask_owner })
    await keepWords(ctx, from, 'Address change.', args)
    const noMail = outcome === 'confirm_on_form' && !mail.byForm
    const formFirst = outcome === 'waiting_for_owner' && reason !== 'both-on-list' && mail.byForm
    return { result: { status: noMail ? 'mail_not_ready' : outcome, moved: ['moved', 'already_moved'].includes(outcome), as_of: iso(ctx.now()),
      ...(noMail ? { ask_owner: mail.ask_owner } : {}), ...(reason && why[reason] ? { why: why[reason] } : {}),
      ...(contactId ? { contact_url: contactUrl(platform, contactId) } : {}),
      ...(formFirst || ['new_address_said_stop', 'confirmation_unclear', 'confirm_on_form', 'stop_kept'].includes(outcome) && !noMail ? await signupPage(platform) : {}),
      note: noMail ? 'Mango cannot mail a confirmation yet, so nothing was moved. Tell the reader it is not done.'
        : moves[outcome] + (formFirst ? ' This installation cannot mail the confirmation itself. Unless the new address signed up already, first ask the reader to sign up with it at signup_url. The owner’s yes then finishes the move.' : ''),
      ...(outcome === 'moved' || outcome === 'confirmation_accepted' ? { payment_note: 'A payment provider keeps its own address for receipts. Change it there if the reader wants that.' } : {}) } }
  },
}), async () => {
  const { byForm, ask_owner } = await confirmationMail(platform)
  return !byForm && ask_owner ? { status: 'mail_not_ready', moved: null, ask_owner, note: 'Mango cannot mail a confirmation yet. Do not tell the reader the address is changed.' }
    : { status: 'taken', moved: null, note: 'Mango did what these two addresses allow: it asked the new inbox to confirm, or put the question on the reader’s page for the owner, or changed nothing. '
        + 'Do not tell the reader the address is changed. Ask the owner to look up the old address under Audience.' }
})

/** The moment the asked pause ends, or undefined when none was asked for. A date is a day on the newsletter's clock. */
async function pauseEnd(args: Record<string, unknown>, db: D1Database, now: number) {
  const day = args.pause_until as string | undefined, days = args.pause_days as number | undefined
  if (day === undefined) return days === undefined ? undefined : now + days * preferenceDay
  if (days !== undefined) throw invalid('Pass pause_days or pause_until, not both.')
  const { timeZone } = await newsletterTimeZone(db), latest = lastPauseDay(now, timeZone), end = resolveRecurringLocalInstant(`${day}T00:00`, timeZone)
  if (end === undefined || end <= now || day > latest) throw invalid(`Pass a real date in pause_until, after today and not after ${latest}, in the newsletter’s time zone ${timeZone}. Nothing was changed.`)
  return end
}

export const readerPreferences = (desk: () => NewsletterDesk, platform: Platform) => sameForEveryAddress(defineTool({
  name: 'mango.subscribers.set_preferences',
  title: 'Set a reader’s topics, pace or pause',
  description: 'Set at the reader’s word what they could set on their own preference page: which topics they get, how often at most, and a pause. Read the current choices with mango.subscribers.status first and use the topic names it gives. '
    + 'Only what you pass changes. Less mail needs the reader’s wish. More mail (a topic back on, a shorter pace, ending a pause early) also needs written_from to be that address. It never subscribes anybody or lifts a stop. '
    + 'When the wish is unclear, ask the reader. Do not guess.',
  scope: 'subscribers:write',
  readOnly: false,
  classes: ['standard'],
  clauses: ['CONT-004', 'CONT-016'],
  inputSchema: { type: 'object', properties: {
    email: { ...readerEmail, description: 'The reader’s address on the list.' }, how, words, written_from: writtenFrom,
    topics_off: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 50, description: 'Topics the reader no longer wants.' },
    topics_on: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 200 }, maxItems: 50, description: 'Topics to turn on again.' },
    at_most_every_days: { type: 'integer', enum: [0, 7, 30], description: '7 or 30 where the company offers it. 0 means every issue.' },
    pause_days: { type: 'integer', enum: [0, 30, 60, 90], description: 'Pause all mail for this long from now. 0 ends a pause. Pass this or pause_until, not both.' },
    pause_until: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Pause all mail until this day, such as 2026-01-31. Mail can come again from the moment that day starts in the newsletter’s time zone, so pass the first day the reader wants mail. At most 90 days ahead. mango.subscribers.status names the zone and the last day.' },
  }, required: ['email', 'how', 'words'], additionalProperties: false },
  outputSchema: { type: 'object' },
  classify: standard,
  // Reading the end here refuses a date that cannot work before an owner is asked, and never refuses the replay of a finished call.
  summary: async (args, ctx) => (await pauseEnd(args, ctx.db, ctx.now()), { target: { name: 'Change mail choices of', email: args.email as string }, items: [asked[args.how as Asked],
    ...(args.topics_off as string[] ?? []).map(topic => `Off: ${topic}`), ...(args.topics_on as string[] ?? []).map(topic => `On: ${topic}`),
    ...(args.at_most_every_days === undefined ? [] : [args.at_most_every_days ? `At most every ${args.at_most_every_days} days` : 'Every issue']),
    ...(args.pause_days === undefined ? [] : [args.pause_days ? `Pause for ${args.pause_days} days` : 'End the pause']),
    ...(args.pause_until === undefined ? [] : [`Pause until ${args.pause_until}, when that day starts`]),
    ...await writtenLine(ctx, args, args.email, 'that address. Check that the message is real when this means more mail')] }),
  async run(args, ctx) {
    const email = await address(ctx.db, args.email), { audienceService } = desk().services, now = ctx.now()
    const off = args.topics_off as string[] | undefined ?? [], on = args.topics_on as string[] | undefined ?? []
    const pace = args.at_most_every_days as number | undefined, asksPause = await pauseEnd(args, ctx.db, now)
    if (!off.length && !on.length && pace === undefined && asksPause === undefined) throw invalid('Pass at least one of topics_off, topics_on, at_most_every_days, pause_days and pause_until.')
    if (off.some(topic => on.includes(topic))) throw invalid('A topic is in both topics_off and topics_on.')
    const status = await ctx.db.prepare('SELECT c.id,c.email_status status FROM contact_email_addresses a JOIN contacts c ON c.id=a.contact_id WHERE a.email=?').bind(email).first<{ id: string; status: string }>()
    if (!status || ['non-subscribed', 'pending'].includes(status.status)) return { result: { status: 'not_subscribed', changed: false,
      note: 'Mango has no confirmed reader at this address, so there are no choices to set.' } }
    if (status.status !== 'subscribed') return { result: { status: 'gets_no_mail', changed: false,
      note: 'This reader gets no mail from Mango now, because they said stop or mail failed. Nothing was changed. Read mango.subscribers.status for which one.' } }
    const page = await audienceService.preferences.readFor(email, (await loadSenderSettings(platform)).displayName, new Date(now))
    if (page.kind !== 'ready') return { result: { status: 'try_again', changed: false, note: 'The reader’s record was busy. Nothing was changed.' } }
    const names = page.topics.map(topic => topic.name), unknown = [...off, ...on].filter(topic => !names.includes(topic))
    if (unknown.length) return { result: { status: 'topic_not_offered', changed: false, topics: names, note: 'A topic you named is not one this reader confirmed. Nothing was changed. Use the names in topics.' } }
    if (pace && !page.settings.options.frequencies.some(value => value === pace)) return { result: { status: 'pace_not_offered', changed: false,
      offered: page.settings.options.frequencies, note: 'The company does not offer that pace. Nothing was changed.' } }
    const paused = page.pausedUntil > now, end = asksPause ?? page.pausedUntil
    const more = on.some(topic => !page.topics.find(item => item.name === topic)!.checked) || (pace !== undefined && pace < page.frequency) || (paused && end < page.pausedUntil)
    if (more && (args.written_from === undefined || await address(ctx.db, args.written_from, 'written_from') !== email)) return { result: { status: 'needs_the_readers_own_message', changed: false,
      note: 'This would send the reader more mail, so it needs a message from that very address in written_from. Nothing was changed. The reader can also use the preference link in any issue.' } }
    await authorize(ctx, 'contact.preferences-requested', status.id, { how: args.how, more_mail: more })
    const saved = await audienceService.preferences.apply(page, { action: 'save', revision: page.contact.revision, settingsRevision: page.settings.revision,
      topics: Object.fromEntries([...off.map(topic => [topic, false]), ...on.map(topic => [topic, true])]), frequency: pace, pause: -1, pausedUntil: end > now ? end : 0, fields: {} }, new Date(now))
    if (saved.kind !== 'saved') return { result: { status: 'try_again', changed: false, note: 'The reader’s choices changed at the same moment. Nothing was changed. Read them again.' } }
    await keepWords(ctx, email, 'Mail choices.', args)
    const left = names.filter(topic => on.includes(topic) || (!off.includes(topic) && page.topics.find(item => item.name === topic)!.checked))
    return { result: { status: 'saved', changed: true, topics_on: left, at_most_every_days: (pace ?? page.frequency) || null, paused_until: end > now ? new Date(end).toISOString() : null,
      note: (left.length ? 'The reader’s choices are saved. They stay subscribed.' : 'Every topic is off, so no issue comes, but the reader is still subscribed. If they want to leave, use mango.subscribers.unsubscribe.')
        + (end > now ? ` The pause ends at ${readMoment(end, page.timeZone)}. Issues that go out before then are not sent later.` : '') } }
  },
}), () => ({ status: 'taken', changed: null, note: 'Mango sets these choices where the address belongs to a confirmed reader, the company offers them, and a wish for more mail came from that very address. Otherwise it changed nothing. '
  + 'Do not tell the reader it is done. The preference link in any issue shows them their choices.' }))
