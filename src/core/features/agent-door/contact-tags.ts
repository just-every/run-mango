import type { Platform } from '@/core/shared/platform'
import { defineTool, ToolRefusal, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { changeTags, contactsByEmail, type TagChange, type UnusableRows } from '../audience/contact-tags'
import { createSegmentEvaluator } from '../audience/segment-evaluation'
import { draftAudience } from './issue-audiences.ts'
import { requireListRead } from './list-knowledge'
import { nativeBatch } from './native-batch'
import { segmentAuthority, segmentInstallation, whileAllowed } from './segment-authority'
import { label } from './segment-definition'

const maxPeople = 5000, maxTags = 10
const limit = maxPeople.toLocaleString('en-AU')
const refused = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })
/** Who the call is about once the addresses are gone: contact IDs, and counts and row numbers for the rest. */
type People = { ids: string[]; notInMango: number | null; unusable: UnusableRows[] }

function changes(args: Record<string, unknown>): TagChange[] {
  const read = (field: string) => [...new Set((args[field] as string[] | undefined ?? []).map(tag => tag.trim()))]
  const add = read('add'), remove = read('remove')
  if (!add.length && !remove.length) throw refused('add', 'Name at least one tag to add or remove.')
  if (add.some(tag => remove.includes(tag))) throw refused('remove', 'The same tag cannot be added and removed in one call.')
  return [...add.map(tag => ({ tag, present: true })), ...remove.map(tag => ({ tag, present: false }))]
}

async function audiencePeople(platform: Platform, ctx: ToolContext, id: string): Promise<People> {
  const rules = await draftAudience(ctx.db, id, ctx.agent.id)
  if (!rules) throw refused('audience_id', 'Choose the newsletter or a saved segment from mango.audiences.list.')
  const evaluation = await createSegmentEvaluator(platform, new Date(ctx.now())).prepare(rules)
  if (evaluation.status !== 'available') throw new ToolRefusal('audience_unavailable', 'Mango cannot tell who is in this audience now. Check it with mango.segments.preview.', { field: 'audience_id' })
  const members = await evaluation.members()
  if (members.length > maxPeople) throw refused('audience_id', `This audience has more than ${limit} people. Choose a narrower segment.`)
  return { ids: members.map(contact => contact.id), notInMango: null, unusable: [] }
}

/** The door saves these working arguments with a held call, so the addresses leave them before anything
 * is saved or shown. An approval then changes the people it was asked about, and no others. */
async function settlePeople(platform: Platform, args: Record<string, unknown>, ctx: ToolContext) {
  if (args.people) return args.people as People
  const emails = args.emails as string[] | undefined, audience = args.audience_id as string | undefined
  if (!emails === !audience) throw refused(emails ? 'audience_id' : 'emails', 'Pass either emails or an audience_id.')
  const people: People = emails ? await contactsByEmail(ctx.db, emails) : await audiencePeople(platform, ctx, audience!)
  delete args.emails
  args.people = people
  return people
}

const tags = (description: string) => ({ type: 'array', minItems: 1, maxItems: maxTags, items: label, description })

export const contactTags = (platform: Platform) => defineTool({
  name: 'mango.contacts.tag',
  title: 'Add or take off tags for people in Mango',
  description: `Add tags, take tags off, or both, for up to ${limit} people a call: emails you already hold, or everyone now in an audience_id. Everyone changes together or nobody does. A repeat changes nothing more. `
    + 'emails also needs subscribers:read, because the counts show who is on the list. audience_id does not. '
    + 'A tag is never consent. No status, evidence, topic or flow changes, nobody is added and nothing is mailed. '
    + 'A tag set here stays as you left it when an import or sync repeats an older profile. '
    + 'The answer gives counts, reasons and row numbers, never addresses. not_in_mango is a count only. To undo, call again with add and remove swapped. Count the people behind a tag with mango.segments.preview.',
  scope: 'contacts:tag', readOnly: false, classes: ['standard'], clauses: ['CONT-015', 'SURFACE-002'],
  inputSchema: {
    type: 'object', additionalProperties: false,
    properties: {
      emails: { type: 'array', minItems: 1, maxItems: maxPeople, items: { type: 'string', maxLength: 1000 }, description: 'One address a row. A bad or repeated row is reported by its number, counted from 1, and never stops the others.' },
      audience_id: { type: 'string', minLength: 1, maxLength: 256, description: 'Instead of emails: newsletter or a saved segment ID from mango.audiences.list.' },
      add: tags('Tags to put on. Use non-personal labels, spelled exactly as in your segments.'),
      remove: tags('Tags to take off.'),
    },
  },
  outputSchema: { type: 'object' },
  async classify(args, ctx, completed) {
    // A tag set on an address can be counted afterwards in a segment, a review and a schedule.
    if (args.emails) requireListRead(ctx, 'Tagging addresses')
    if (completed) return structuredClone([...completed])
    changes(args)
    const { ids } = await settlePeople(platform, args, ctx)
    return [{ class: 'standard', facts: { measure: ids.length } }]
  },
  summary(args) {
    const { ids } = args.people as People
    return { items: [
      ...changes(args).map(({ tag, present }) => `${present ? 'Add' : 'Take off'} the tag “${tag}”`),
      `${ids.length.toLocaleString('en-AU')} ${ids.length === 1 ? 'person' : 'people'} in Mango`,
      'No consent, topic or flow changes, and nothing is mailed.',
    ] }
  },
  async run(args, ctx) {
    const { ids, notInMango, unusable } = args.people as People, paired = await segmentInstallation(platform)
    if (!paired) throw new ToolRefusal('unauthenticated', 'This installation is not connected to its business yet.')
    const change = await changeTags(platform.database, ids, changes(args)), now = ctx.now()
    await nativeBatch(ctx)([
      ctx.db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
        VALUES(?,?,'contact-tags',?,'contacts.tagged','agent',?,?,?,?)`)
        .bind(crypto.randomUUID(), 'contact-tags:' + ctx.operationId, ctx.operationId, ctx.agent.id,
          JSON.stringify({ sponsor: ctx.person.id, approvedBy: ctx.approvers.map(person => person.id), people: change.people, tags: change.tags }), now, now),
      change.statement,
      whileAllowed(ctx.db, segmentAuthority(platform, ctx, paired.business, undefined, 'mango.contacts.tag')),
    ])
    return { result: {
      people: change.people, tags: change.tags, not_in_mango: notInMango,
      ...(change.beingMerged ? { being_merged: change.beingMerged } : {}),
      unusable_rows: unusable.map(({ reason, rows }) => ({ reason, count: rows.length, rows })),
      undo: 'Call again for the same people with add and remove swapped. People counted in already_so would change too.',
    } }
  },
})
