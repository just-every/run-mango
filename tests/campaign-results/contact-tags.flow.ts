import { expect } from '@playwright/test'
import { error, fresh } from './agent-newsletter'

const tag = 'mango.contacts.tag', scope = 'contacts:tag subscribers:read'
const reader = (n: number) => `segment-reader-${n}@example.test`
const automatic = { id: 'all', class: '*', do: 'autonomous' }

/** An agent tags people it already knows, or a whole segment. Tags change and nothing else does. */
export async function tagReaders(site, segment: { id: string; members: number }) {
  const rows = async (statement: string, ...values: unknown[]) =>
    (await (await site.database('DB')).prepare(statement).bind(...values).all()).results
  const permission = async () => JSON.stringify([
    await rows('SELECT id,email_status,sms_status,merge_lock FROM contacts ORDER BY id'),
    await rows('SELECT * FROM consent_evidence ORDER BY id'), await rows('SELECT * FROM subscriber_topic_opt_outs ORDER BY contact_id,topic'),
    await rows('SELECT * FROM contact_suppressions ORDER BY id'), await rows('SELECT * FROM recipient_steps ORDER BY id'),
  ])
  let imports = 0
  // What a contact import leaves for one person, each time it is repeated.
  const importWeekly = async () => {
    imports++
    for (const n of [1, 2]) await (await site.database('DB')).prepare(`INSERT INTO contact_history(id,contact_id,kind,detail,occurred_at,created_at,updated_at)
      VALUES(?,?,'incumbent-profile','{"fields":{},"tags":["weekly"],"topics":[]}',?,?,?)`)
      .bind(`tag-import-${imports}-${n}`, 'segment-reader-' + n, ...Array(3).fill(Date.now())).run()
  }
  const change = async args => {
    const answer = await site.call(tag, args, scope)
    expect(error(answer)).toBeUndefined()
    return answer.result.structuredContent
  }
  const tagged = async (value: string) => (await site.tool('mango.segments.preview', { definition: { name: 'Tagged', exclusions: [],
    inclusion: { version: 1, operator: 'all', predicates: [{ sourceType: 'contact', field: 'tags', comparator: 'contains', value }] } } }, 'segments:read')).member_count

  await importWeekly()
  const before = await permission()
  const swap = { emails: [reader(1), ` ${reader(2).toUpperCase()} `, reader(4), 'not an address', reader(1), 'stranger@example.test', ''],
    add: ['market-day'], remove: ['weekly'] }
  expect(await site.status(tag, { ...swap, ...fresh() }, 'segments:write campaigns:write')).toBe(403)
  expect(error(await site.call(tag, { ...swap, add: ['weekly'], ...fresh() }, scope))).toBe('invalid_arguments')
  expect(error(await site.call(tag, { ...swap, audience_id: segment.id, ...fresh() }, scope))).toBe('invalid_arguments')
  expect(await tagged('weekly')).toBe(2)
  const key = fresh(), first = await change({ ...swap, ...key })
  expect(first).toMatchObject({ people: 3, not_in_mango: 1, tags: [
    { tag: 'market-day', change: 'added', changed: 3, already_so: 0 }, { tag: 'weekly', change: 'taken_off', changed: 2, already_so: 1 },
  ], unusable_rows: [
    { reason: 'Email address is not valid', count: 1, rows: [4] }, { reason: 'Repeats an earlier row', count: 1, rows: [5] }, { reason: 'No email address', count: 1, rows: [7] },
  ] })
  expect([await tagged('market-day'), await tagged('weekly')]).toEqual([3, 0])
  expect(await change({ ...swap, ...key })).toEqual(first)
  expect((await change({ ...swap, ...fresh() })).tags.map(row => row.changed)).toEqual([0, 0])

  // The same old profile arrives again: the tag stays off until someone adds it.
  await importWeekly()
  expect(await tagged('weekly')).toBe(0)
  expect((await change({ emails: swap.emails, add: ['weekly'], remove: ['market-day'], ...fresh() })).tags.map(row => row.changed)).toEqual([3, 3])
  expect([await tagged('market-day'), await tagged('weekly')]).toEqual([0, 3])
  expect(await change({ audience_id: segment.id, add: ['regular'], ...fresh() })).toMatchObject({ people: segment.members, not_in_mango: null })
  expect(await tagged('regular')).toBe(segment.members)

  // Held for the owner: the request keeps no address, and an approval changes the people it named.
  await site.policy([automatic, { id: 'hold', class: 'standard', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
  const saved = async () => (await rows("SELECT saved FROM agent_door_approvals WHERE json_extract(saved,'$.tool')=?", tag)).map(row => row.saved)
  const asked = { emails: [reader(4), reader(5), 'stranger@example.test'], add: ['regular guest'], ...fresh() }
  const held = await site.call(tag, asked, scope)
  expect(held.result.structuredContent).toBeUndefined()
  const [request] = await saved()
  expect(request).toContain('segment-reader-4')
  expect(request).not.toMatch(/segment-reader-\d+@|stranger/)
  expect((await site.decide(held)).body.approval.state).toBe('executed')
  expect(await change(asked)).toMatchObject({ people: 2, not_in_mango: 1, tags: [{ changed: 2 }] })
  const forgotten = await site.call(tag, { ...asked, emails: [reader(4), reader(10)], ...fresh() }, scope)
  expect(forgotten.result.structuredContent).toBeUndefined()
  await site.policy([automatic])
  expect(await tagged('regular guest')).toBe(2)
  expect(await permission()).toBe(before)

  const records = await rows("SELECT actor_type,actor_id,detail_json FROM lifecycle_audit_entries WHERE action='contacts.tagged' ORDER BY occurred_at,id")
  expect(records).toHaveLength(5)
  for (const record of records) {
    expect(record).toMatchObject({ actor_type: 'agent', actor_id: site.reader.agent_id })
    expect(JSON.parse(record.detail_json)).toMatchObject({ sponsor: expect.any(String), tags: expect.any(Array) })
    expect(record.detail_json).not.toMatch(/@|segment-reader|stranger/)
  }
  expect(JSON.parse(records.at(-1).detail_json).approvedBy).toHaveLength(1)
  // Erasing one person takes the requests that named them, and their tags.
  let { receipt } = await site.api('/api/contacts/segment-reader-10', 'DELETE')
  while (receipt.state === 'pending') ({ receipt } = await site.api('/api/audience/erasures/' + receipt.reference + '/resume', 'POST'))
  expect((await saved()).join()).not.toContain('segment-reader-10')
  expect(await rows("SELECT tag FROM contact_tag_overrides WHERE contact_id='segment-reader-10'")).toEqual([])
}
