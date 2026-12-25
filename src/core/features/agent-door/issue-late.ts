import type { Platform } from '@/core/shared/platform'
import { lateLetters } from '../lifecycle/late-copies'
import type { SchedulerObservation } from '../lifecycle/scheduler-observation'

/** What to say of waiting copies while the minute job does not run, or nothing. A letter that has begun can go on through the queue. */
export const standsStill = ({ state, lastTickAt }: Pick<SchedulerObservation, 'state' | 'lastTickAt'>) => state === 'observed' ? ''
  : `Mango’s minute job ${lastTickAt ? `last ran at ${lastTickAt} and should run every minute` : 'has not run yet'}. A letter that has begun can go on by itself for a while. Other letters and series may not start until it runs again. Tell the owner now, and whoever put Mango online.`

/** Letters whose waiting copies cannot all leave in time: the numbers, and how this agent or the owner allows more time. */
export async function lateWork(platform: Platform, agentId: string, pageUrl: (campaignId: string) => string) {
  const letters = await lateLetters(platform)
  if (!letters.length) return new Map<string, never>()
  // The letter must be this agent's own. The write checks the decision, the business and the owner's settings again.
  const { results } = await platform.database.$client.prepare(`SELECT r.id,r.updated_at saved,r.draft_audience_id audience,r.content_digest digest FROM campaign_revisions r
      JOIN campaign_approval_requests ar ON ar.revision_id=r.id AND ar.campaign_id=r.campaign_id
      JOIN agent_door_audit d ON ar.idempotency_key='agent-schedule:'||d.id AND d.agent=? AND json_extract(d.row,'$.tool')='mango.issues.schedule'
      WHERE r.id IN (SELECT value FROM json_each(?))`).bind(agentId, JSON.stringify(letters.map(letter => letter.revisionId)))
      .all<{ id: string; saved: number; audience: string; digest: string }>()
  return new Map(letters.map(letter => {
    const own = results.find(row => row.id === letter.revisionId), { later } = letter
    const next = !later ? '' : own ? ' To ask for that time, call mango.issues.schedule with ask_for_more_time as its arguments.'
      : ' Tell the owner now. They can allow that time at page_url.'
    return [letter.revisionId, {
      copies_waiting: letter.waiting, would_miss: letter.wouldMiss, send_by: letter.sendBy, feasible_send_by: later?.at ?? null, time_zone: letter.timeZone,
      page_url: pageUrl(letter.campaignId),
      ...(own && later ? { ask_for_more_time: { campaign_id: letter.campaignId, revision_id: letter.revisionId, saved_at: own.saved, audience_id: own.audience,
        review_digest: own.digest, send_by: later.at } } : {}),
      says: `${letter.says}${next}`,
    }] as const
  }))
}
