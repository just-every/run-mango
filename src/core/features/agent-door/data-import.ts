import type { Platform } from '@/core/shared/platform'
import { defineTool, ToolRefusal, type AnswerEntry, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { createAudienceImportTarget } from '../audience/import-target'
import { actingAgent } from '../audience/import-authority'
import { maxContactImportRows } from '../audience/import-limits'
import { FileProblem, maxFileBytes, unpackFiles, type SentFile } from '../audience/agent-import/files'
import { answersChanged, audienceImports, listAgentPlans, readAgentPlan, type AgentPlan } from '../audience/agent-import/manifest'
import { groupQuestions, scopeQuestions } from '../audience/agent-import/answers'
import { planAgain, planAgentFiles } from '../audience/agent-import/plan'
import { withoutPeople } from '../audience/agent-import/review'
import { AgentImportRefusal, applyAgentPlan, standing, takenBackWords, undoAgentPlan, type Caller, type Standing } from '../audience/agent-import/run'
import { importedNow, keptByUndo } from '../audience/agent-import/readback'
import { presetStatuses } from '../audience/import-types'
import { plainPreset } from '../move-in/incumbent-policy'
import { requireListRead } from './list-knowledge'
import { nativeBatch } from './native-batch'
import { whileAllowed } from './segment-authority'
import { importAuthority, importScope } from './import-authority'

const clauses = ['CONT-004', 'CONT-010', 'CONT-038', 'SURFACE-002']
const maxArgument = 3_600_000

export const importAnswers: Record<string, AnswerEntry> = {
  import_refused: { message: 'Mango did not do this import step.', next: 'Read mango.data.import_status for where the import stands.' },
}
const refusal = (error: unknown): never => {
  if (error instanceof AgentImportRefusal) throw new ToolRefusal('import_refused', error.message, { cause: error.refused, next: error.next })
  throw error
}
const wrong = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })

const planId = { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'From mango.data.import_plan or mango.data.import_status.' }
const file = {
  type: 'object', additionalProperties: false, required: ['name', 'source'],
  description: 'One export, as text, or as gzip when it is long. One of the two.',
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 200, description: 'The file’s own name, different for each file.' },
    source: { enum: Object.keys(presetStatuses), description: 'What the file is. Mailchimp and Brevo give one file per status. kit, beehiiv, omnisend, customerio and activecampaign read each person’s status in the file. csv-subscribed, csv-unsubscribed, csv-cleaned and csv-non-subscribed are for any other tool; mango is Mango’s own audience export.' },
    text: { type: 'string', minLength: 1, maxLength: maxArgument, description: 'The CSV as it is, UTF-8.' },
    gzip: { type: 'string', minLength: 1, maxLength: maxArgument, description: 'The CSV compressed with gzip, in base64. Send it from a script: a list of thousands is too long to write out.' },
    columns: { type: 'object', additionalProperties: { type: 'string', maxLength: 300 }, description: 'Only where Mango reads a column wrongly or not at all: its field to the file’s own column name, such as { "status": "Subscriber State" }. The plan shows under columns which names it used. For csv-subscribed map email, affirmative status, occurred_at, capture_method and any consent_text and consent_version. Only a separate column can serve as confirmed_at.' },
  },
}

async function caller(platform: Platform, ctx: ToolContext, tool: 'mango.data.import_plan' | 'mango.data.import_apply' | null): Promise<Caller> {
  const authority = await importAuthority(platform, ctx, tool), { sql, bindings } = authority
  return {
    platform, standalone: !platform.agentInstallation, reviewOrigin: origins(platform, ctx), principalId: ctx.person.id, agent: { id: ctx.agent.id, name: ctx.agent.name }, now: ctx.now,
    context: actingAgent({ ...audienceImports,
      storage: { database: platform.database.$client, targets: createAudienceImportTarget(platform.config.contactHashSalt) },
      authorization: { principalId: ctx.person.id, predicate: () => ({ sql, params: bindings }) } }, ctx.agent.id),
    first: (primary, rest = []) => nativeBatch(ctx)([primary, ...rest, whileAllowed(ctx.db, authority)]),
  }
}

const available = (platform: Platform, ctx: ToolContext, { manifest }: AgentPlan) => platform.agentInstallation
  ? !manifest.standalone : manifest.standalone && manifest.agent.id === ctx.agent.id

async function findPlan(platform: Platform, ctx: ToolContext, args: Record<string, unknown>) {
  const plan = await readAgentPlan(platform.database.$client, ctx.person.id, String(args.plan_id))
  return plan && available(platform, ctx, plan) ? plan : undefined
}

async function named(platform: Platform, ctx: ToolContext, args: Record<string, unknown>) {
  const plan = await findPlan(platform, ctx, args)
  if (!plan) throw new ToolRefusal('import_refused', 'Mango holds no such plan for this owner.', { cause: 'plan_not_found', next: 'Read mango.data.import_status for the plans it holds, or send the files to mango.data.import_plan.' })
  return plan
}

/** The owner’s questions, word for word, with what is answered. Only the owner answers, on the Import page. */
function ownerQuestions({ id, manifest }: AgentPlan, origin: string) {
  const { review, answers } = manifest, open = review.groups.filter(group => !group.accepted)
  return {
    open: open.length, people_waiting: open.reduce((sum, group) => sum + (group.waiting ?? group.people), 0), answer_at: `${origin}/app/audience/import?plan=${id}`,
    review_required: Boolean(manifest.standalone && !answers && !manifest.settled),
    about: Object.entries(scopeQuestions).map(([field, label]) => ({ asks_for: label, answer: answers?.consent[field] || null })),
    groups: review.groups.map(group => ({
      group: group.sourceName, people: group.people, attested: group.accepted, waiting: group.waiting,
      // Older exports call this answer "confirmed". A CSV attestation never claims a second event.
      ...(group.sourceKey.startsWith(plainPreset + ':') ? {
        ...(!group.accepted ? { confirmed: false } : {}),
        require_confirmation: answers?.attestations.find(item => item.sourceKey === group.sourceKey)?.requireConfirmation ?? false,
      } : { confirmed: group.accepted }),
      ...(group.reason ? { because: group.reason } : {}), statements: groupQuestions(group, answers),
    })),
    ...(answersChanged(manifest) ? { answered_since: true } : {}),
  }
}

const heard = {
  signed_up_again: 'The files show that they left and were subscribed in the old tool again later. It told them they are on the list. Mango keeps them off until they confirm in Mango. Tell the owner, who can send them the sign-up page.',
  still_listed: 'They left, and the old tool still calls them subscribed. The files do not show that they signed up there again after they left, and cannot rule it out. Ask the owner to unsubscribe them there. If you or the owner recorded their stop in Mango by mistake, leave them there and tell the owner: only they can join Mango again, on the sign-up page.',
  leave_alone: 'They complained, asked never to be written to again, were blocked, or mail to them failed. Do not ask them back. Ask the owner to take them off in the old tool too.',
}
/** People who left and are subscribed in these files. Who they are is for the owner’s signed-in page only. */
function leftButListed({ manifest: { review } }: AgentPlan, state: Standing['state'], origin: string) {
  const groups = Object.entries(heard).flatMap(([group, meaning]) => { const people = review.listed?.[group as keyof typeof heard]; return people ? [[group, { people, meaning }]] : [] })
  return groups.length ? { left_but_subscribed_there: { ...Object.fromEntries(groups), owner_page: `${origin}/app/audience/import`,
    note: `${state === 'planned' ? 'The page names them to the owner once this import has started.' : 'The page names them to the owner.'} Every opt-out stays, and Mango writes to none of them. Do not start a sign-up for them.` } } : {}
}

const people = ({ manifest: { review: { counts } } }: AgentPlan) => counts.created + counts.updated

function planned(plan: AgentPlan, state: Standing['state'], origin: string) {
  const { manifest } = plan, { counts, stopsMail, statusUnread, rejected, notes, tags, columns } = manifest.review, questions = ownerQuestions(plan, origin)
  const next = state === 'applied' ? 'These files are already applied, and nothing in them is new. There is nothing to apply.'
    : state === 'undone' ? takenBackWords(manifest).join(' ')
    : state !== 'planned' ? 'This import has started. Go on with mango.data.import_apply and this plan_id.'
      : statusUnread?.length ? `Nobody is written yet, and do not apply this plan. Mango read no status in ${statusUnread.join(', ')}, so it does not know who left there. Look in columns for the column that says who is subscribed. Send every file again with a new idempotency_key and name that column under columns of its file, such as { "status": "Subscriber State" }. If the file has none, export it again with the status.`
      : questions.answered_since ? 'The owner saved answers. Call mango.data.import_plan again with this plan_id and a new idempotency_key before applying.'
      : questions.review_required || questions.open && !manifest.answers ? `Nobody is written yet. Ask the owner to review these files and save their answers in Mango at ${questions.answer_at}. Only the owner can attest. Then call mango.data.import_plan with this plan_id and a new idempotency_key.`
        : `Nobody is written yet. ${questions.people_waiting ? 'The owner did not affirm all permissions. Those people stay off the list. ' : ''}Compare the counts and evidence with the owner. After they agree, call mango.data.import_apply with this plan_id and a new idempotency_key.`
  return { plan_id: plan.id, state, already_applied: state === 'applied', files: manifest.files.map(({ name, preset }) => ({ name, source: preset })), counts, ...(stopsMail ? { stops_mail: { people: stopsMail, meaning: 'They get mail now and would not after this import, though they did not opt out. Tell the owner before you apply.' } } : {}), ...(statusUnread?.length ? { status_unread: statusUnread } : {}), ...leftButListed(plan, state, origin),
    owner_questions: questions, evidence: manifest.review.evidenceKinds, rejected, notes, tags, columns, next }
}

const origins = (platform: Platform, ctx: ToolContext) => platform.config.local ? ctx.origin : platform.config.publicBaseUrl.origin

export const importPlan = (platform: Platform) => {
  // Request-local: the door saves a held call's arguments, and people's details must not wait there.
  const contents = new WeakMap<object, SentFile[]>()
  return defineTool({
    name: 'mango.data.import_plan', title: 'Preview an audience import',
    description: `Read a newsletter audience exported from another tool and say what importing it would do. Nobody is written and nobody is mailed. Send every file of the export in one call: up to 10 files, ${maxFileBytes / 1_000_000} MB unpacked and ${maxContactImportRows.toLocaleString('en-US')} rows. An opt-out in any file wins over every other file. Sending files also needs subscribers:read, because the counts show who is on the list already. You get counts, reasons with row numbers, and the consent questions only the owner can answer; no addresses. left_but_subscribed_there counts people who left and are subscribed in these files, among them those who signed up again in the old tool: tell the owner. Give the owner owner_questions.answer_at for this plan. If review_required, wait for their review even if there are no questions. After they save, call again with that plan_id and a fresh idempotency_key, compare counts, then use mango.data.import_apply.`,
    scope: importScope(platform), readOnly: false, untrusted: true, classes: ['standard'], clauses,
    inputSchema: { type: 'object', additionalProperties: false, properties: { files: { type: 'array', minItems: 1, maxItems: 10, items: file }, plan_id: planId } },
    outputSchema: { type: 'object' },
    classify(args, ctx) {
      if (args.files) requireListRead(ctx, 'Previewing a list')
      if (Array.isArray(args.files) && !contents.has(args)) {
        contents.set(args, args.files as SentFile[])
        args.files = (args.files as SentFile[]).map(({ name, source }) => ({ name, source }))
      }
      return [{ class: 'standard', facts: { measure: 1 } }]
    },
    summary: args => ({ items: [args.plan_id ? `Read the files of import plan ${args.plan_id} again` : `Preview an audience import from ${(args.files as SentFile[] | undefined ?? []).map(item => item.name).join(', ')}. Nobody is written.`] }),
    async run(args, ctx) {
      if ((args.files === undefined) === (args.plan_id === undefined)) throw wrong('files', 'Send files, or the plan_id of a plan to read again: one of the two.')
      const files = contents.get(args)
      if (args.files && !files) throw new ToolRefusal('import_refused', 'This preview waited for an approval, and Mango does not keep the files of a waiting call.', { cause: 'files_not_kept', next: 'The owner can import these files directly in Mango under Audience → Import contacts. No files were kept.' })
      const by = await caller(platform, ctx, 'mango.data.import_plan')
      let plan: AgentPlan
      try { plan = files ? await planAgentFiles(by, await unpackFiles(files)) : await planAgain(by, await named(platform, ctx, args)) }
      catch (error) {
        if (error instanceof FileProblem) throw wrong('files', error.message)
        if (error instanceof AgentImportRefusal || error instanceof ToolRefusal || !(error instanceof Error) || /D1_|SQLITE|IMPORT_/.test(error.message)) return refusal(error)
        // The reader's own words for a file it cannot use.
        throw wrong('files', withoutPeople(error.message))
      }
      return { result: planned(plan, (await standing(by, plan)).state, origins(platform, ctx)) }
    },
  })
}

export const importApply = (platform: Platform) => defineTool({
  name: 'mango.data.import_apply', title: 'Apply or take back an audience import',
  description: 'Write the people of a plan into the audience, or take the import back with undo true. A long import takes several calls: repeat with the same plan_id and a new idempotency_key until done is true. Each part is written whole or not at all, and repeating a call writes nobody twice. Consent answers, opt-outs and suppressions hold as the plan says. No mail is sent, and no welcome series or flow starts. Undo removes the people the import added, restores those it changed, and keeps every opt-out.',
  scope: importScope(platform), readOnly: false, classes: ['standard', 'sensitive', 'destructive'], clauses,
  inputSchema: { type: 'object', additionalProperties: false, required: ['plan_id'], properties: { plan_id: planId, undo: { type: 'boolean', description: 'True takes the import back instead.' } } },
  outputSchema: { type: 'object' },
  // The whole import is decided once, on the call that starts it or its undo, with everyone counted.
  async classify(args, ctx, completed) {
    if (completed) return [...completed]
    const plan = await findPlan(platform, ctx, args), routine = { class: 'standard' as const, facts: { measure: 1 } }
    // Nothing to decide about a plan Mango does not hold: the call says so.
    if (!plan) return [routine]
    const { startedAt, settled, undoAt } = plan.manifest
    const whole = { measure: people(plan), kind: 'imported records' }
    if (args.undo === true) return undoAt || settled?.state === 'undone' || !startedAt ? [routine] : [routine, { class: 'destructive', facts: whole }]
    // An import that was taken back starts no more: the call says so, and asks nobody to decide.
    return startedAt || settled?.state === 'undone' ? [routine] : [routine, { class: 'sensitive', facts: whole }]
  },
  async summary(args, ctx) {
    const plan = await findPlan(platform, ctx, args)
    if (!plan) return { items: ['An audience import Mango does not hold. Nothing would change.'] }
    const { counts, groups, stopsMail } = plan.manifest.review
    return { target: { id: plan.id, name: args.undo === true ? `Take back an audience import of ${people(plan)} people` : `Import ${counts.created} new and ${counts.updated} changed people into the audience` },
      items: [`Files: ${plan.manifest.files.map(item => item.name).join(', ')}`, ...(stopsMail && args.undo !== true ? [`Stops mail for ${stopsMail} ${stopsMail === 1 ? 'person who gets' : 'people who get'} it now and did not opt out`] : []), ...Object.entries(counts).map(([key, value]) => `${key.replaceAll('_', ' ')}: ${value}`),
        ...groups.map(group => `${group.sourceName}: ${group.people} people, ${group.accepted ? 'you attested to the scope' : 'no new permission from this file'}`)] }
  },
  async run(args, ctx) {
    const by = await caller(platform, ctx, 'mango.data.import_apply'), undo = args.undo === true
    const plan = await named(platform, ctx, args)
    let now: Standing
    try { now = await (undo ? undoAgentPlan : applyAgentPlan)(by, plan) } catch (error) { return refusal(error) }
    const done = ['applied', 'undone', 'cancelled'].includes(now.state)
    return { result: { plan_id: plan.id, state: now.state, records: { done: now.done, total: now.total }, done,
      ...(!undo && done ? leftButListed((await readAgentPlan(platform.database.$client, ctx.person.id, plan.id)) ?? plan, now.state, origins(platform, ctx)) : {}),
      ...(undo && done ? { kept: await keptByUndo(platform.database.$client, ctx.person.id, plan.id) } : {}),
      next: !done ? `Call mango.data.import_apply again with the same plan_id${undo ? ', undo true' : ''} and a new idempotency_key.`
        : now.state === 'applied' ? 'Read it back with mango.data.import_status and compare with the old tool. Nobody was mailed.'
          : now.state === 'cancelled' ? 'Nobody had been written. The files are deleted.' : 'The people this import added are gone and those it changed are as they were, except anybody counted in kept: a person changed them since (they unsubscribed, for example), so they stay as they are now. Every opt-out stays.' } }
  },
})

export const importStatus = (platform: Platform) => defineTool({
  name: 'mango.data.import_status', title: 'Read an audience import back',
  description: 'Where an import stands, and what Mango holds now of the people it wrote: counts by whether they can be mailed, and by tag. Without plan_id, the latest imports made this way. No addresses.',
  scope: importScope(platform), readOnly: true, untrusted: true, classes: ['standard'], clauses: ['CONT-010', 'CONT-038', 'SURFACE-007'],
  inputSchema: { type: 'object', additionalProperties: false, properties: { plan_id: planId } }, outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  summary: () => ({ items: ['Read an audience import back'] }),
  async run(args, ctx) {
    const by = await caller(platform, ctx, null), db = platform.database.$client, origin = origins(platform, ctx)
    if (args.plan_id === undefined) {
      const plans = (await listAgentPlans(db, ctx.person.id)).filter(plan => available(platform, ctx, plan))
      return { result: { imports: await Promise.all(plans.map(async plan => {
        const { state, done, total } = await standing(by, plan), { manifest } = plan
        return { plan_id: plan.id, state, records: { done, total }, files: manifest.files.map(item => item.name), counts: manifest.review.counts,
          open_questions: ownerQuestions(plan, origin).open, planned_at: new Date(manifest.plannedAt).toISOString(), ...(manifest.settled ? { settled_at: new Date(manifest.settled.at).toISOString() } : {}) }
      })), next: plans.length ? 'Read one with its plan_id.' : 'No agent has prepared an import here. Send the files to mango.data.import_plan. An import the owner started on their own page is not listed: mango.newsletter.report counts its readers as they arrive.' } }
    }
    const plan = await named(platform, ctx, args), { state, done, total } = await standing(by, plan), review = planned(plan, state, origin)
    return { result: { ...review, records: { done, total }, holds_now: state === 'planned' ? null : await importedNow(platform.database, ctx.person.id, plan.id),
      next: state === 'applied' ? !plan.manifest.standalone && review.owner_questions.people_waiting ? `Applied. ${review.owner_questions.people_waiting} people are not subscribed because the owner has not confirmed their consent. Once the owner answers at ${review.owner_questions.answer_at}, send the same files to mango.data.import_plan again.` : 'Applied. Compare holds_now with the old tool.'
        : state === 'undoing' ? 'Go on with mango.data.import_apply and undo true until done is true.' : review.next } }
  },
})
