import type { Platform } from '@/core/shared/platform'
import { sha256 } from '@/core/shared/ids'
import { recipientOptOuts } from '../audience/public-resubscribe-policy'
import { activeHoldout, globalHoldoutReason, isContactHeldOut, mergedIntoContact } from '../audience/global-holdout'
import type { CustomerReason } from './customer-reasons'
import { hour, keyOf, recorded, triggerFacts, type CustomerRules } from './customer-triggers'

type Person = { id: string; at: number }
type Kind = CustomerReason['kind']
// Bounded because every held destination is hashed and checked.
export const peopleChecked = 10000

/** The address to use and what Mango holds about it. The primary address is
 * the only choice: a block on it is never avoided through another address. */
export const primaryAddress = (contact: string) => `(SELECT x.id FROM contact_email_addresses x JOIN contacts xc ON xc.id=x.contact_id
  WHERE x.contact_id=${contact} ORDER BY x.email=xc.email DESC,x.channel_status_at DESC,x.id LIMIT 1)`

// A person who left through any customer message has left these messages,
// whichever kind they were: by its link, its preference page or their mail provider.
export const leftHere = (contact: string) => `(EXISTS(SELECT 1 FROM public_action_tokens t JOIN recipient_steps lr ON lr.id=t.recipient_step_id
  JOIN customer_flow_nodes ln ON ln.revision_id=lr.revision_id WHERE t.contact_id=${contact} AND t.used_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM recipient_steps lr JOIN customer_flow_nodes ln ON ln.revision_id=lr.revision_id
    WHERE lr.contact_id=${contact} AND lr.message_unsubscribed_at IS NOT NULL))`

/**
 * Who may be written to under this reason now. Newsletter consent is neither
 * needed nor touched. A suppression, complaint, bounce, owner block or erasure
 * stops both kinds. Marketing also stops on any opt-out, pause, topic choice or
 * holdout. A service message passes an earlier newsletter opt-out, and stops
 * on one made after what it is about (at), or made from a customer message.
 */
export async function writable(platform: Platform, kind: Kind, sender: string, people: Person[], now: number) {
  const db = platform.database.$client, answers = new Map<string, { destination: string } | { reason: string }>()
  if (!people.length) return answers
  const { results } = await db.prepare(`SELECT c.id,c.email_status contactStatus,c.email_status_at contactAt,c.merge_lock lock,
      a.email destination,a.channel_status addressStatus,a.channel_status_at addressAt,p.paused_until pausedUntil,
      EXISTS(SELECT 1 FROM subscriber_topic_opt_outs o WHERE o.contact_id=c.id AND o.sender=?) topic,${leftHere('c.id')} leftHere
    FROM contacts c LEFT JOIN contact_email_addresses a ON a.id=${primaryAddress('c.id')}
    LEFT JOIN subscriber_preferences p ON p.contact_id=c.id
    WHERE c.id IN (SELECT value FROM json_each(?))`).bind(sender, JSON.stringify(people.map(person => person.id)))
    .all<{ id: string; contactStatus: string; contactAt: number; lock: string | null; destination: string | null
      addressStatus: string; addressAt: number | null; pausedUntil: number | null; topic: number; leftHere: number }>()
  const hashes = new Map(await Promise.all(results.filter(row => row.destination)
    .map(async row => [row.id, await sha256(`${platform.config.contactHashSalt}:${row.destination}`)] as const)))
  const list = JSON.stringify([...hashes.values()])
  const [blocks, outs, holdout] = await Promise.all([
    db.prepare("SELECT DISTINCT destination_hash hash FROM contact_suppressions WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?))")
      .bind(list).all<{ hash: string }>(),
    db.prepare("SELECT destination_hash hash,id,reason,occurred_at at,created_at FROM surviving_opt_outs WHERE channel='email' AND destination_hash IN (SELECT value FROM json_each(?))")
      .bind(list).all<{ hash: string; id: string; reason: string; at: number; created_at: number }>(),
    kind === 'marketing' ? activeHoldout(db, new Date(now)) : null,
  ])
  const blocked = new Set(blocks.results.map(row => row.hash))
  const optOuts = new Map<string, typeof outs.results>()
  for (const out of outs.results) optOuts.set(out.hash, [...optOuts.get(out.hash) ?? [], out])
  const found = new Map(results.map(row => [row.id, row]))
  for (const { id, at } of people) {
    const row = found.get(id), hash = hashes.get(id)
    const reason = await (async () => {
      if (!row) return 'contact-gone'
      if (row.lock) return 'contact-merging'
      if (!row.destination || !hash) return 'no-email-address'
      const statuses = [row.contactStatus, row.addressStatus], subscribed = statuses.every(status => status === 'subscribed')
      const left = subscribed ? [] : optOuts.get(hash) ?? []
      if (statuses.includes('suppressed') || blocked.has(hash)
        || !recipientOptOuts(left.map(out => ({ id: out.id, reason: out.reason, createdAt: new Date(out.created_at) })))) return 'suppressed'
      if (row.leftHere && !subscribed) return 'left-customer-messages'
      const optedOut = left.length > 0 || statuses.includes('unsubscribed')
      if (kind === 'marketing') {
        if (optedOut) return 'opted-out'
        if (row.topic) return 'newsletter-topic-left'
        if ((row.pausedUntil ?? 0) > now) return 'paused-by-person'
        if (holdout && await isContactHeldOut(holdout, id, () => mergedIntoContact(db, id, holdout.startedAt))) return globalHoldoutReason
        return
      }
      if (left.some(out => out.reason.startsWith('erasure'))) return 'erased-before'
      // The operator records an opt-out for someone who asked the company
      // itself, and another tool of the company passes one on. Both are wider than a newsletter unsubscribe.
      if (left.some(out => out.reason === 'operator-recorded-opt-out' || out.reason === 'company-stop')) return 'opted-out'
      const latest = Math.max(0, ...left.map(out => out.at), ...(row.contactStatus === 'unsubscribed' ? [row.contactAt] : []),
        ...(row.addressStatus === 'unsubscribed' ? [row.addressAt ?? 0] : []))
      if (optedOut && latest >= at) return 'opted-out-since'
    })()
    answers.set(id, reason ? { reason } : { destination: row!.destination! })
  }
  return answers
}

/** People already on this path, including through a merged contact, or already
 * written to about the same event by another flow with this trigger. Both reads
 * start from the person, so thousands already on the path cost each one nothing.
 * onPath binds the flow twice. */
export const onPath = (contact: string) => `(EXISTS(SELECT 1 FROM recipient_steps pr CROSS JOIN customer_flow_nodes pn ON pn.revision_id=pr.revision_id
  WHERE pr.contact_id=${contact} AND pn.flow_id=?)
  OR EXISTS(SELECT 1 FROM contact_merges pm CROSS JOIN customer_flow_nodes pn CROSS JOIN recipient_steps pr
    ON pr.revision_id=pn.revision_id AND pr.contact_identity_key=pm.merged_contact_id
    WHERE pm.survivor_contact_id=${contact} AND pn.flow_id=?))`
export const elsewhere = (contact: string, at: string) => `EXISTS(SELECT 1 FROM recipient_steps er JOIN customer_flow_nodes en ON en.revision_id=er.revision_id
  JOIN customer_flow_runs ew ON ew.revision_id=en.flow_id
  JOIN campaign_revision_candidates ec ON ec.revision_id=er.revision_id AND ec.contact_identity_key=er.contact_identity_key
  WHERE er.contact_id=${contact} AND ew.trigger_key=? AND ew.revision_id<>? AND er.transport_disposition<>'skipped'
    AND ec.matched_at>${at}-${24 * hour})`

/** Everyone the trigger names today, each with one outcome. It cannot know
 * people whose event has not been recorded yet. */
export async function previewPeople(platform: Platform, rules: CustomerRules, flowId: string, firstDueHours: number,
  reason: CustomerReason | undefined, sender: string, startedAt: number, enrollUntil: number, now: number) {
  const db = platform.database.$client, facts = triggerFacts(rules)
  const goal = recorded(rules.goalEvent, 'f.contact_id', 'f.goal_from')
  const { results } = await db.prepare(`WITH facts AS (${facts.sql})
    SELECT f.contact_id id,f.at,f.since,${goal.sql} goal,${onPath('f.contact_id')} started,${elsewhere('f.contact_id', 'f.at')} other
    FROM facts f ORDER BY f.at DESC,f.contact_id LIMIT ${peopleChecked + 1}`)
    .bind(...facts.params, ...goal.params, flowId, flowId, keyOf(rules.trigger), flowId)
    .all<Person & { since: number; goal: number; started: number; other: number }>()
  const truncated = results.length > peopleChecked, people = results.slice(0, peopleChecked)
  const permitted = await writable(platform, reason?.kind ?? 'marketing', sender, people.map(({ id, since }) => ({ id, at: since })), now)
  return { truncated, people: people.map(person => {
    const due = person.at + firstDueHours * hour, answer = permitted.get(person.id)!
    const why = person.started ? 'already-in-this-flow'
      : person.goal ? 'goal-already-recorded'
      : person.at >= enrollUntil ? 'after-enrolment-ends' : due < startedAt ? 'due-before-activation' : due + rules.sendWithinHours * hour <= now ? 'too-late'
      : person.other ? 'written-to-by-another-flow' : 'reason' in answer ? answer.reason : null
    return { contact_id: person.id, started_by: person.at, first_message_due: due, why }
  }) }
}
