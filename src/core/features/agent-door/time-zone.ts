import { isIanaTimeZone } from '@/core/features/lifecycle/schedule'
import { changeNewsletterTimeZone } from '@/core/features/settings/newsletter-time-zone'
import { zoneChangeWords, type NewsletterZone } from '@/core/features/settings/newsletter-zone'
import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { nativeBatch } from './native-batch'

/** The setting as every answer gives it, with what to ask while nobody has chosen. */
export const zoneAnswer = ({ timeZone, chosen }: NewsletterZone) => ({
  time_zone: timeZone,
  chosen_by_owner: chosen,
  ask_owner: chosen ? null : `Nobody has chosen the newsletter time zone, so ${timeZone} applies. Ask the owner which one the company uses. Set it with mango.settings.time_zone (settings:write), or the owner sets it in Settings → Newsletter time zone.`,
})

/** The owner's one newsletter time zone, changed as the Settings page changes it. */
export const newsletterZoneChange = (current: NewsletterZone) => defineTool({
  name: 'mango.settings.time_zone',
  title: 'Set the newsletter time zone',
  description: `Set the one time zone that turns the newsletter's local times into moments: send_at, the calendar, new steps, new recurring drafts and starters. It is ${current.timeZone} now. `
    + 'Use the zone the owner names. Letters already scheduled or approved never move. The answer says how many letters, timed drafts and recurring schedules kept their own time. '
    + 'Read the setting without changing it in mango.setup.status (setup:read).',
  scope: 'settings:write',
  readOnly: false,
  classes: ['standard'],
  clauses: ['MGMT-001', 'CAMP-006', 'SURFACE-002'],
  inputSchema: {
    type: 'object',
    properties: { time_zone: { type: 'string', minLength: 1, maxLength: 100, description: 'An IANA time zone, for example Europe/Dublin or America/Denver.' } },
    required: ['time_zone'],
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  summary: args => ({ items: [`Change the newsletter time zone from ${current.timeZone} to ${args.time_zone}`] }),
  async run(args, ctx) {
    const timeZone = args.time_zone as string
    if (!isIanaTimeZone(timeZone)) throw new ToolRefusal('invalid_arguments', 'Pass an IANA time zone such as Europe/Dublin.', { field: 'time_zone', reason: 'unknown time zone' })
    const change = await changeNewsletterTimeZone(ctx.db, timeZone, { type: 'agent', id: ctx.agent.id }, nativeBatch(ctx))
    return { result: {
      time_zone: change.timeZone, previous_time_zone: change.previous,
      scheduled_letters_unchanged: change.kept.scheduledLetters,
      timed_drafts_unchanged: change.kept.timedDrafts,
      recurring_schedules_unchanged: change.kept.recurringSchedules,
      note: zoneChangeWords(change),
    } }
  },
})
