import { expect } from '@playwright/test'
import { error, fresh, newsletter } from './agent-newsletter'

const kinds = ['listed', 'unlisted', 'stopped', 'paused'] as const
type Kind = typeof kinds[number]
const words = 'Please, as I wrote.', how = 'email'
const hold = [{ id: 'sign', class: '*', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }]
const block = [{ id: 'none', class: '*', do: 'blocked' }]
const allow = [{ id: 'all', class: '*', do: 'autonomous' }]

/** Every call that names one person, with the one scope the tool asks for. The two that end mail come last,
 * so the four addresses still differ while the others are asked. */
const calls: [string, string, (email: string, unused: string) => Record<string, unknown>][] = [
  ['mango.subscribers.set_preferences', 'subscribers:write', email => ({ email, how, words, topics_off: ['newsletter'] })],
  ['mango.subscribers.set_preferences', 'subscribers:write', email => ({ email, how, words, pause_days: 0 })],
  ['mango.subscribers.set_preferences', 'subscribers:write', email => ({ email, how, words, written_from: email, pause_days: 60 })],
  ['mango.subscribers.move_address', 'subscribers:write', (email, unused) => ({ old_email: email, new_email: unused, how, words })],
  ['mango.subscribers.move_address', 'subscribers:write', (email, unused) => ({ old_email: unused, new_email: email, written_from: unused, how, words })],
  ['mango.subscribers.signup', 'subscribers:write', email => ({ email, how, words, came_from: 'support inbox' })],
  ['mango.subscribers.stop_all', 'subscribers:write', email => ({ email, how, words, asked_at: '2024-01-01T00:00:00Z' })],
  ['mango.subscribers.stop_all', 'subscribers:write', email => ({ email, how, words })],
  ['mango.subscribers.unsubscribe', 'preferences:write', email => ({ email, reason: 'email' })],
]
/** Calls whose answers, or the counts they make possible, would tell. Without subscribers:read each address is refused alike. */
const refused: [string, string, (email: string) => Record<string, unknown>][] = [
  ['mango.contacts.tag', 'contacts:tag', email => ({ emails: [email], add: ['market-day'] })],
  ['mango.data.import_plan', 'data:import', email => ({ files: [{ name: 'one.csv', source: 'mailchimp-subscribed', text: `Email Address,OPTIN_TIME\n${email},2024-03-01 00:00:00\n` }] })],
  ['mango.subscribers.status', 'subscribers:write', email => ({ email })],
  ['mango.subscribers.stops', 'subscribers:write', email => ({ emails: [email] })],
  ['mango.subscribers.left', 'subscribers:write', () => ({ since: '2026-01-31T09:00:00Z' })],
]

/** The whole answer, without what is new in every answer: ids, digests of the agent's own words, times and the retry state. */
const whole = answer => ({ status: answer.status, body: JSON.stringify(answer.body)
  .replace(/"id":\d+/g, '"id":0')
  .replace(/"requestState":"[^"]+"/g, '"requestState":"…"')
  .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, 'TIME')
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID')
  .replace(/\b[0-9a-f]{64}\b/g, 'DIGEST') })

/** An agent without subscribers:read reads the same words for a reader, a stranger, somebody who left and somebody who paused. */
export async function sameForEveryAddress() {
  const address = (kind: Kind, turn: string) => `${kind}-${turn}@example.test`
  const turns = ['now', 'later'], readers = turns.flatMap(turn => kinds.filter(kind => kind !== 'unlisted').map(kind => address(kind, turn)))
  await newsletter(readers, async site => {
    for (const turn of turns) {
      await site.optOut(address('stopped', turn))
      expect(await site.tool('mango.subscribers.set_preferences', { email: address('paused', turn), how, words, pause_days: 30, ...fresh() }, 'subscribers:write subscribers:read'))
        .toMatchObject({ status: 'saved' })
    }
    const state = async (turn: string) => Promise.all(kinds.map(async kind => {
      const { subscription, choices } = await site.tool('mango.subscribers.status', { email: address(kind, turn) }, 'subscribers:read')
      return [subscription?.state ?? null, Boolean(choices?.paused_until)]
    }))
    // One call for the four addresses, one after another: each may mail a confirmation at the shared pace.
    const four = async (index: number, turn: string, answer: (name: string, args: Record<string, unknown>, scope: string) => Promise<any>) => {
      const [name, scope, args] = calls[index], answers: any[] = []
      for (const kind of kinds) {
        await site.waitForHandoff()
        answers.push(await answer(name, { ...args(address(kind, turn), `unused-${index}-${turn}-${kinds.indexOf(kind)}@example.test`), ...fresh() }, scope))
      }
      for (const [position, one] of answers.entries()) expect(whole(one), `${name} ${index}: ${kinds[position]}`).toEqual(whole(answers[0]))
      return answers
    }
    const all = calls.map((_, index) => index)

    // Refused by the policy: nothing is done, and nothing is told.
    await site.policy(block, { silentOnSends: true })
    for (const index of all) for (const answer of await four(index, 'now', site.call)) expect(error(answer)).toBe('policy_blocked')
    await site.policy(allow)
    for (const [name, scope, args] of refused) {
      const answers = await Promise.all(kinds.map(kind => site.call(name, { ...args(address(kind, 'now')), ...fresh() }, scope)))
      for (const answer of answers) {
        expect(error(answer)).toBe('insufficient_scope')
        expect(whole(answer)).toEqual(whole(answers[0]))
      }
    }
    const first = await state('now')
    expect(first.map(([, paused]) => paused)).toEqual([false, false, false, true])
    expect(new Set(first.map(item => JSON.stringify(item))).size).toBe(4)

    // Done at once.
    for (const index of all) for (const { result } of await four(index, 'now', site.call)) {
      expect(result.isError).toBeFalsy()
      expect(result.structuredContent.note).toContain(index === all.length - 1 ? 'This does not say whether the address was on the list' : 'This answer is the same for every address')
    }
    // Waiting for the owner, then collected after the yes.
    await site.policy(hold)
    for (const index of all) {
      const sent: [string, Record<string, unknown>, string][] = []
      const waiting = await four(index, 'later', async (...call) => { sent.push(call as any); return site.call(...call) })
      for (const answer of waiting) {
        expect(answer.result.resultType).toBe('input_required')
        expect(['executed', 'refused']).toContain((await site.decide(answer)).body.approval.state)
      }
      const collected = await Promise.all(sent.map(call => site.call(...call)))
      for (const answer of collected) expect(whole(answer), calls[index][0] + ' after the yes').toEqual(whole(collected[0]))
    }
    // The work was done all the same: whoever had to be stopped is.
    await site.policy(allow)
    for (const turn of turns) expect((await state(turn)).map(([name]) => name)).toEqual(Array(4).fill('stopped'))
  })
}
