import { expect } from '@playwright/test'
import { commit, error, fresh, newsletter, schedule, sendScope, sendTime } from './agent-newsletter'

/** Two issues approved for the same readers. Only the first one gets more time. */
export async function delayedMoves() {
  const names = ['moves', 'pending', 'before', 'after', 'lost', 'steady', 'later', 'failed']
  const at = (name: string) => name + '@example.test', minute = 60000
  await newsletter(names.map(at), async site => {
    const confirm = async (name: string) => {
      const text = site.edge.sends.findLast(send => send.to === at(name)).body.content.find(part => part.type === 'text/plain').value
      const response = await site.request(text.match(/https:\/\/\S+\/consent\/confirm\/\S+/)[0], { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' })
      expect(response.status).toBe(200)
      await response.body.cancel()
    }
    const status = (name: string) => site.tool('mango.subscribers.status', { email: at(name) }, 'subscribers:read')
    const letter = async (subject: string, start: number) => {
      const { campaign_id, revision_id } = await site.draft({ subject, send_at: sendTime(start), send_by: sendTime(start + 38 * minute) })
      const args = commit(await site.review(campaign_id))
      expect((await site.decide(await site.send(args))).body.approval.state).toBe('executed')
      expect(await site.tool(schedule, args, sendScope)).toMatchObject({ scheduled: true, recipients: names.length })
      return {
        report: () => site.report(campaign_id),
        owner: () => site.owner(campaign_id),
        rows: async () => (await site.api(`/api/campaigns/${campaign_id}/recipients?revisionId=${revision_id}`)).rows,
        relay: () => site.marketing().filter(send => send.body.subject === subject).map(send => send.to).sort(),
      }
    }
    await site.tick()
    await site.policy([{ id: 'all', class: '*', do: 'autonomous' },
      { id: 'sign', class: 'commitment', do: 'approval', approver: ['sponsor'], wait: 'PT1H' }])
    site.queues.hold()
    const first = await letter('Plums', site.now() + 2 * minute)
    const next = await letter('Peaches', site.now() + 30 * 60 * minute)
    const original = (await first.owner()).steps[0]
    const frozen = await first.rows()
    const identities = rows => rows.map(row => [row.recipientStepId, row.contactId])
    expect(frozen.map(row => row.destination).sort()).toEqual(names.map(at).sort())

    // Both leave after approval. They press the new links on opposite sides of the original deadline.
    for (const name of ['before', 'after']) {
      await site.optOut(at(name))
      await site.subscribe(at(name))
      expect(site.edge.sends.filter(send => send.to === at(name))).toHaveLength(2)
    }
    await site.signup(at('newcomer'))
    await site.advance(25 * minute)
    const short = (await first.report()).still_open.send_by_too_early
    expect(short.copies_waiting).toBe(6)
    const request = { ...short.ask_for_more_time, ...fresh() }
    expect(error(await site.otherAgent(schedule, { ...request, ...fresh() }, sendScope))).toBe('invalid_arguments')
    const pending = await site.send(request)
    expect(pending.result.resultType).toBe('input_required')
    const id = pending.result._meta['com.runeditrun/approval'].id
    const { approval } = await site.person('/agents/api/approvals/' + id)
    expect(approval.summary.items).toContainEqual(expect.stringContaining('6 of 8 copies'))
    expect(approval.classes.find(item => item.class === 'external').facts.measure).toBe(8)

    // During review one move completes, one waits for proof and one old inbox bounces.
    for (const name of ['moves', 'pending', 'failed']) {
      await site.waitForHandoff()
      expect(await site.tool('mango.subscribers.move_address', { old_email: at(name), new_email: at(name + '.new'),
        how: 'email', words: 'I have a new address.', written_from: at(name), ...fresh() }, 'subscribers:read subscribers:write'))
        .toMatchObject({ status: 'confirmation_accepted' })
      if (name !== 'pending') await confirm(name + '.new')
    }
    await site.notify(site.edge.sends.find(send => send.to === at('failed')), ['bounce'], { type: 'bounce', reason: '550 no such user' })
    await confirm('before')
    expect((await status('before')).subscription.state).toBe('subscribed')
    expect((await status('pending')).address_change.state).toBe('waiting_for_reader')
    const eligible = ['later', 'lost', 'moves', 'pending', 'steady'].map(at)
    const waiting = await first.rows()
    expect(waiting.filter(row => row.eligibleForMoreTime).map(row => row.destination).sort()).toEqual(eligible)
    expect(waiting.every(row => row.sendByAt === original.sendByAt)).toBe(true)
    expect((await first.owner()).late).toMatchObject([{ waiting: 5 }])
    expect((await first.report()).still_open).toMatchObject({ copies_waiting: 8, send_by_too_early: { copies_waiting: 5 } })
    expect(first.relay()).toEqual([])

    expect((await site.decide(pending)).body.approval.state).toBe('executed')
    const receipt = await site.tool(schedule, request, sendScope)
    expect(receipt).toMatchObject({ more_time: true, copies: 5, send_by: short.feasible_send_by })
    expect((await first.owner()).steps[0]).toMatchObject({ sendByAt: original.sendByAt, dispatchUntil: receipt.send_by })
    const extended = await first.rows()
    expect(identities(extended)).toEqual(identities(frozen))
    for (const row of extended) expect(row.sendByAt).toBe(eligible.includes(row.destination) ? receipt.send_by : original.sendByAt)
    await site.optOut(at('later'))
    await site.advance(17 * minute)
    await confirm('after')
    expect((await status('after')).subscription.state).toBe('subscribed')
    expect((await first.report()).still_open.send_by_too_early).toBeUndefined()

    site.edge.loseResponseFor(at('lost'))
    await site.reopen()
    site.queues.release()
    const drain = async issue => expect.poll(async () => {
      await site.tick()
      return (await issue.report()).still_open.rest_finished
    }, { timeout: 45000 }).toBe(true)
    await drain(first)
    await site.reopen()
    await site.tick()
    const replay = await site.call(schedule, request, sendScope)
    expect(replay.result._meta['com.runeditrun/receipt']).toMatchObject({ approval_id: id, decision_id: pending.decision.id })
    expect(replay.result.structuredContent).toEqual(receipt)
    const { entries } = await site.api('/api/activity?action=later-send-by-allowed')
    expect(entries.map(entry => [entry.actorType, entry.detail.copies, entry.detail.from, entry.detail.to]))
      .toEqual([['agent', 5, Date.parse(original.sendByAt), Date.parse(receipt.send_by)]])
    const final = await first.rows()
    expect(identities(final)).toEqual(identities(frozen))
    const destinations = disposition => final.filter(row => row.disposition === disposition).map(row => row.destination).sort()
    expect(destinations('accepted')).toEqual(['moves.new', 'pending', 'steady'].map(at))
    expect(destinations('handoff-unknown')).toEqual([at('lost')])
    expect(first.relay()).toEqual([...destinations('accepted'), at('lost')].sort())
    for (const name of ['before', 'after', 'later', 'failed']) expect(final.find(row => row.destination === at(name)))
      .toMatchObject({ disposition: 'skipped', reason: name === 'failed' ? 'destination-changed' : 'channel-not-subscribed' })
    const { results } = await first.report()
    expect(results).toMatchObject({ accepted: 3, delivered: 0, handoff_unknown: 1, skipped: 4, skip_reasons: [{ code: 'reader_left_out', count: 4 }] })
    expect(results.expired_unsent).toBeFalsy()

    // The second issue still has an open window. A new subscription cannot revive its old copy either.
    await site.optOut(at('lost'))
    await site.advance(Date.parse((await next.owner()).steps[0].scheduledAt) - site.now() + minute)
    await drain(next)
    expect(next.relay()).toEqual(['moves.new', 'pending', 'steady'].map(at))
    expect((await next.report()).results).toMatchObject({ accepted: 3, skipped: 5 })
    expect(first.relay()).toHaveLength(4)
  }, { movableClock: true })
}
