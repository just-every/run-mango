import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import type { heldLandingPages } from '../audience/landing-pages/repository'
import { schedulerObservation, type SchedulerObservation } from '../lifecycle/scheduler-observation.ts'
import type { MailReadiness } from './mail-readiness'
import type { newsletterLinks } from './newsletter-links'
import type { websiteForm } from './signup-form'
import type { zoneAnswer } from './time-zone'

const why = {
  paused: 'Agents are paused, so every page an agent published is closed.',
  policy_changed: 'The company adopted a new policy after this page was published. A page stays open only under the policy it was published with.',
  policy_expired: 'The policy this page was published with has expired and was not renewed.',
}
const reopen = (reason: keyof typeof why, own: boolean) => reason === 'paused' ? 'Ask the owner to resume agents at /agents. The page then opens by itself if the policy is unchanged.'
  : reason === 'policy_expired' ? 'Nothing to publish. The page opens by itself once the Business renews the same policy. Ask the owner to check this installation’s connection in Run Edit Run.'
  : own ? 'Read mango.forms.review with this form_id. If pending_changes is false, save the same fields again with mango.forms.draft, form_id and revision_id, and read mango.forms.review again. '
    + 'Then call mango.forms.publish with that revision_id and review_digest. The policy in force now decides whether the owner must approve.'
  : 'Another agent published this page. Ask the owner to have that agent publish it again, or to retire it in Audience → Signup landing pages.'

/** Published pages a visitor cannot open now, with the reason and what brings each one back. */
const heldPages = (pages: Awaited<ReturnType<typeof heldLandingPages>>, agent: string) => pages.map(page => ({
  form_id: page.id, slug: page.slug, title: page.title, reason: page.reason, says: why[page.reason], next: reopen(page.reason, page.agent === agent),
}))

/** The minute job that sends everything. Ready mail settings send nothing while it stands still. */
const scheduleAnswer = ({ state, lastTickAt, outcome }: SchedulerObservation) => ({ state, last_run_at: lastTickAt, outcome,
  says: state === 'not-observed' ? 'The minute job has never run here. Nothing is sent until it does.'
    : state === 'overdue' ? `The minute job last ran at ${lastTickAt} and should run every minute. While it stands still, a letter that has begun can go on by itself for a while. Letters due more than 12 hours after their approval, series and whatever waits after an outage do not start.`
      : outcome === 'failed' ? `The minute job ran at ${lastTickAt} and failed. Letters that are due may be waiting. The Worker’s log has the cause.`
        : outcome?.startsWith('blocked') ? `The minute job ran at ${lastTickAt} and held all sending (${outcome}).`
          : `The minute job runs. It last started at ${lastTickAt}.`,
  next: state === 'observed' && (outcome === 'completed' || outcome === 'running') ? null : 'Tell the owner now, and whoever put Mango online. They follow “It stopped working” in OPERATIONS.md, in the source of this Mango.' })

export const setupStatus = (mail: (senderSaved: boolean) => Promise<MailReadiness>, zone: ReturnType<typeof zoneAnswer>,
  closed: () => ReturnType<typeof heldLandingPages>, form: () => ReturnType<typeof websiteForm>, links: () => ReturnType<typeof newsletterLinks>) => defineTool({
  name: 'mango.setup.status',
  title: 'What is set up, and what mail still needs',
  description: 'Start here on a new installation. mail says whether signup pages, signup confirmations and newsletters have what they need in settings. It never shows that mail was sent or delivered. '
    + 'Each mail.missing entry names what is absent, what it stops and what to ask the owner for. '
    + 'mail.newsletters reads confirmed_readers_only while the owner’s switch for mail to customers is off at Run Edit Run. '
    + 'schedule says whether the minute job that sends everything is running. '
    + 'mail.sender_check says whether the sender check is in force, the exact moment it ends and how an owner renews it. Ask for the renewal before planning an issue past that moment. '
    + 'held_signup_pages lists published pages that visitors find closed right now, each with why and what brings it back. mail.signup_pages then reads held. '
    + 'before_first_signup is a decision to settle before sharing a signup page, or null. '
    + 'newsletter_time_zone is the zone every newsletter local time is read in. If ask_owner is not null, settle it before proposing a send time. '
    + 'website_form is the sign-up form for the company’s own website: its url, the exact embed_code to paste, allowed_sites, how_often and what to do next. '
    + 'newsletter_links says whether an issue may link to the company’s own website. Ask the owner to allow a missing host before you ask for a yes to the issue.',
  scope: 'setup:read',
  readOnly: true,
  classes: ['standard'],
  clauses: ['MGMT-001'],
  inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  outputSchema: {
    type: 'object',
    properties: {
      ownerClaimed: { type: 'boolean' },
      senderProfileSaved: { type: 'boolean' },
      mail: { type: 'object' },
      schedule: { type: 'object' },
      held_signup_pages: { type: 'array', items: { type: 'object' } },
      newsletter_time_zone: { type: 'object' },
      website_form: {
        type: 'object',
        properties: {
          url: { type: 'string' },
          embed_code: { type: 'string' },
          popup_code: { type: ['string', 'null'] },
          allowed_sites: { type: 'array', items: { type: 'string' } },
          how_often: { type: 'string' },
          how_often_is_default: { type: 'boolean' },
          consent_text: { type: 'string' },
          next: { type: 'string' },
        },
        required: ['url', 'embed_code', 'popup_code', 'allowed_sites', 'how_often', 'how_often_is_default', 'consent_text', 'next'],
        additionalProperties: false,
      },
      newsletter_links: {
        type: 'object',
        properties: {
          own_website_missing: { type: 'array', items: { type: 'string' } },
          next: { type: 'string' },
        },
        required: ['own_website_missing', 'next'],
        additionalProperties: false,
      },
    },
    required: ['ownerClaimed', 'senderProfileSaved', 'mail', 'schedule', 'held_signup_pages', 'newsletter_time_zone', 'website_form', 'newsletter_links'],
    additionalProperties: false,
  },
  classify: () => [{ class: 'standard', facts: { measure: 1 } }],
  async run(_args, { db, agent }) {
    const state = await db.prepare(`SELECT
      EXISTS(SELECT 1 FROM oa_bootstrap WHERE singleton=1) AS ownerClaimed,
      EXISTS(SELECT 1 FROM sender_settings WHERE id='business') AS senderProfileSaved
    `).first<Record<string, number>>()
    const senderProfileSaved = state?.senderProfileSaved === 1
    const [readiness, pages, website_form, newsletter_links, last] = await Promise.all([mail(senderProfileSaved), closed(), form(), links(), schedulerObservation(db).read()])
    const held = heldPages(pages, agent.id)
    return { result: {
      ownerClaimed: state?.ownerClaimed === 1,
      senderProfileSaved,
      mail: held.length && readiness.signup_pages === 'ready' ? { ...readiness, signup_pages: 'held' } : readiness,
      schedule: scheduleAnswer(last),
      held_signup_pages: held,
      newsletter_time_zone: zone,
      website_form,
      newsletter_links,
    } }
  },
})
