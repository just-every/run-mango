import type { Platform } from '@/core/shared/platform'
import { signupDescription } from '../audience/signup-routes'
import { changeSignupForm, defaultFrequency, embedOrigin, frequencyWords, loadSignupSettings, maxEmbedOrigins, signupEmbed, type SignupSettings } from '../audience/signup-settings'
import { loadSenderSettings } from '../settings/sender-persistence'
import { defineTool, ToolRefusal } from '../../../vendor/base/agent-door/index.ts'
import { nativeBatch } from './native-batch'

const askHowOften = `The form still says “${defaultFrequency}”, the words it starts with. Ask the owner how often they write and pass their words to mango.settings.signup_form as how_often.`

/** The hosted sign-up form as an agent puts it on the company's website. */
export async function websiteForm(platform: Platform, origin: string, settings: SignupSettings) {
  // The consent text names the saved sender.
  await loadSenderSettings(platform)
  const { url, embed, popupEmbed } = signupEmbed(settings, origin)
  const { consentText, frequencyDisclosure } = signupDescription(platform, settings.frequencyDisclosure)
  const undecided = frequencyDisclosure === defaultFrequency
  return {
    url, embed_code: embed, popup_code: popupEmbed,
    allowed_sites: settings.embedOrigins,
    how_often: frequencyDisclosure, how_often_is_default: undecided,
    consent_text: consentText,
    next: [settings.embedOrigins.length
      ? 'Paste embed_code where the form belongs, on a page of a site in allowed_sites. On any other site the frame stays empty.'
      : 'No website may show this form yet, so the frame would stay empty. Ask the owner which website it is for. Allow that site with mango.settings.signup_form (settings:write) and allow_sites, '
        + 'or the owner adds it in Audience → Hosted form and embed → Allowed embed origins. Then paste embed_code into the page.',
    undecided ? askHowOften : ''].filter(Boolean).join(' '),
  }
}

const refused = (field: string, reason: string) => new ToolRefusal('invalid_arguments', reason, { field, reason })

function allowedSite(value: string) {
  const address = value.includes('://') ? value : `https://${value}`
  const host = URL.canParse(address) ? new URL(address).host : ''
  // The host goes into a response header, so only plain host names pass.
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*(:\d+)?$/.test(host)) throw refused('allow_sites', `“${value}” is not one website. Pass an exact origin such as https://www.example.com, without a wildcard.`)
  if (value !== `https://${host}`) throw refused('allow_sites', `Pass “https://${host}” instead of “${value}”: https, the host and nothing after it. That allows every page of the site.`)
  return value
}

/** The two settings as the call leaves them. The other form settings are never part of it. */
function wanted(args: Record<string, unknown>, current: SignupSettings) {
  const allow = (args.allow_sites as string[] | undefined ?? []).map(allowedSite)
  const stop = args.stop_allowing_sites as string[] | undefined ?? []
  if (!allow.length && !stop.length && args.how_often === undefined) throw refused('allow_sites', 'Pass allow_sites, stop_allowing_sites or how_often.')
  for (const site of stop) {
    if (!embedOrigin.safeParse(site).success) throw refused('stop_allowing_sites', `Copy the site exactly as allowed_sites gives it, not “${site}”.`)
    if (allow.includes(site)) throw refused('stop_allowing_sites', `${site} cannot be allowed and stopped in one call.`)
  }
  const embedOrigins = [...new Set([...current.embedOrigins, ...allow])].filter(site => !stop.includes(site))
  if (embedOrigins.length > maxEmbedOrigins) throw refused('allow_sites', `At most ${maxEmbedOrigins} sites can show the form. Stop allowing one first.`)
  const words = args.how_often === undefined ? undefined : frequencyWords.safeParse(args.how_often)
  if (words && !words.success) throw refused('how_often', words.error.issues[0].message)
  return { embedOrigins, frequencyDisclosure: words?.data ?? current.frequencyDisclosure }
}

const named = (sites: string[]) => sites.join(', ') || 'none'

function changeWords(before: SignupSettings, after: ReturnType<typeof wanted>) {
  const added = after.embedOrigins.filter(site => !before.embedOrigins.includes(site))
  const stopped = before.embedOrigins.filter(site => !after.embedOrigins.includes(site))
  return [
    added.length ? `Now allowed to show the form: ${named(added)}.` : '',
    stopped.length ? `No longer allowed: ${named(stopped)}. The frame there is empty from the next page load.` : '',
    after.frequencyDisclosure === before.frequencyDisclosure ? ''
      : `Every sign-up form now says “${after.frequencyDisclosure}”. It said “${before.frequencyDisclosure}”. Visitors agree to these words with the consent text. `
        + 'A form already open in a browser is refused once and asks the visitor to reload and agree again. People who signed up earlier keep the words they agreed to.',
  ].filter(Boolean).join(' ')
}

/** The two settings an embed needs, changed as the Audience page changes them. */
export const signupFormChange = (platform: Platform, origin: string, current: SignupSettings) => defineTool({
  name: 'mango.settings.signup_form',
  title: 'Allow a website to show the sign-up form',
  description: 'Allow the company’s website to show the hosted sign-up form, stop allowing one, or set how often the form says you write. Use the site and the words the owner names. '
    + 'The answer returns website_form with the exact embed_code to paste into the page. '
    + 'Changing how_often changes what new visitors agree to. The bot check, kiosk, popup, guide and opt-in settings stay as they are. '
    + 'Read website_form without changing it in mango.setup.status (setup:read).',
  scope: 'settings:write',
  readOnly: false,
  classes: ['live'],
  clauses: ['FORM-001', 'SURFACE-002', 'SURFACE-006'],
  inputSchema: {
    type: 'object',
    properties: {
      allow_sites: { type: 'array', minItems: 1, maxItems: maxEmbedOrigins, items: { type: 'string', minLength: 1, maxLength: 300 },
        description: 'Exact https origins to add, for example https://www.example.com. No path. www.example.com and example.com are two sites.' },
      stop_allowing_sites: { type: 'array', minItems: 1, maxItems: maxEmbedOrigins, items: { type: 'string', minLength: 1, maxLength: 300 },
        description: 'Origins to take off, exactly as allowed_sites gives them.' },
      how_often: { type: 'string', minLength: 3, maxLength: 200, description: 'How often the newsletter goes out, in words a visitor reads, for example “One letter a month”.' },
    },
    additionalProperties: false,
  },
  outputSchema: { type: 'object' },
  classify(args, _ctx, completed) {
    if (completed) return structuredClone([...completed])
    // Refuse a wrong address before anybody is asked to approve it.
    wanted(args, current)
    // Every visitor sees the change at once, so it is a change to a running service, not a draft.
    return [{ class: 'live', facts: { measure: 1, service: 'signup:newsletter' } }]
  },
  summary(args) {
    const { embedOrigins, frequencyDisclosure } = wanted(args, current), sites = named(current.embedOrigins)
    return { items: [
      named(embedOrigins) === sites ? `Keep the websites that may show the sign-up form: ${sites}`
        : `Change the websites that may show the sign-up form from ${sites} to ${named(embedOrigins)}`,
      frequencyDisclosure === current.frequencyDisclosure ? `Keep how often the form says you write: “${frequencyDisclosure}”`
        : `Change how often the form says you write from “${current.frequencyDisclosure}” to “${frequencyDisclosure}”`,
    ] }
  },
  async run(args, ctx) {
    const before = await loadSignupSettings(platform), after = wanted(args, before)
    const note = changeWords(before, after)
    if (note && !await changeSignupForm(ctx.db, before, after, ctx.agent.id, nativeBatch(ctx))) {
      throw new ToolRefusal('conflict', 'Someone changed the sign-up form settings at the same moment. This call changed nothing.',
        { next: 'Read website_form in mango.setup.status, then call again with a new idempotency_key if the change is still wanted.' })
    }
    return { result: {
      website_form: await websiteForm(platform, origin, { ...before, ...after }),
      previous: { allowed_sites: before.embedOrigins, how_often: before.frequencyDisclosure },
      note: note || 'Nothing changed. The settings were already as you asked.',
    } }
  },
})
