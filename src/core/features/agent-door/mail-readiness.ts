import type { Platform } from '@/core/shared/platform'
import { companyMailRelay } from '../company-mail/connection'
import { createCompanyMailStore } from '../company-mail/store'
import { outsideOffWords } from '../company-mail/words'
import { landingBlocker } from '../audience/landing-pages/publication'
import { loadNewsletterFirstContent } from '../audience/first-content'
import { activeProviderHolds } from '../lifecycle/provider-holds'
import { inspectionUnread, senderCheckEnd } from '../sender-verification/check-end'
import { configuredFrom } from '../sender-verification/identity'
import { senderReasonText } from '../sender-verification/reason-text'
import type { SenderInspection } from '../sender-verification/types'
import { loadSenderSettings } from '../settings/sender-persistence'
import { publicFormState } from './public-form-state'
import { postalAddressWait, senderIdentitySchema, senderProfileSchema } from '../settings/sender-validation'

type Stops = 'signup_pages' | 'signup_confirmations' | 'newsletters'
type Missing = { needs: string; stops: Stops[]; ask_owner: string }

/** The missing provider itself, from configuration alone: one cause and the one request to the owner that clears it. */
export async function providerWait(platform: Platform): Promise<Missing | undefined> {
  const { config } = platform
  const capabilities = await platform.mailer.capabilities()
  if (config.local || config.mailOff) return {
    // An agent cannot publish a page whose visitors could never confirm.
    needs: 'mail_provider', stops: config.mailOff ? ['signup_pages', 'signup_confirmations', 'newsletters'] : ['signup_confirmations', 'newsletters'],
    ask_owner: config.local
      ? 'Mail stays off on a copy running on a computer. Ask the owner to deploy Mango with their own SendGrid or Resend account (docs/install.md).'
      : 'Mail is off for this installation (MAIL_PROVIDER=none). Ask the owner to redeploy Mango with their own SendGrid or Resend account (docs/install.md).',
  }
  if (capabilities.configured && capabilities.canSendMarketing) return
  if (capabilities.configured && capabilities.deliveryEventsVerified === false) return {
    // Confirmations may go out before the first signed event, never over a connection that reports an error.
    needs: 'delivery_events', stops: platform.confirmationMailer || capabilities.detail.startsWith('delivery-events-missing') ? ['newsletters'] : ['signup_confirmations', 'newsletters'],
    ask_owner: 'The sending connection has no working signed delivery events. Ask the owner to check Settings → Sending connection, then send the inbox check from Settings.',
  }
  return {
    // Managed mail keeps its own route for confirmations, whatever the newsletter connection does.
    needs: 'newsletter_provider', stops: platform.confirmationMailer ? ['newsletters'] : ['signup_confirmations', 'newsletters'],
    ask_owner: 'No provider is connected for newsletters. Ask the owner to connect their own SendGrid or Resend account in Settings → Sending connection.'
      + (platform.confirmationMailer ? ' The managed relay sends sign-in and confirmation mail only.' : ''),
  }
}

/** Readers consent to one exact sender name, so a later change leaves everyone who signed up before it out of reach. */
export async function senderNameWait(platform: Platform, saved?: boolean) {
  const { $client: db } = platform.database
  saved ??= Boolean(await db.prepare("SELECT 1 AS saved FROM sender_settings WHERE id='business'").first())
  if (saved || platform.config.mailSenderOverrides?.displayName || (await loadNewsletterFirstContent(db))?.senderName) return null
  return `Nobody has chosen the sender name. Readers would agree to hear from “${platform.config.mailSender.displayName}”, and a later change stops newsletters to everyone who signed up before it. `
    + 'Ask the owner to save the name in Settings → Sender identity before sharing a signup page.'
}

/** What stands between this installation and its first delivered newsletter. Every item is the owner's to supply. */
export async function mailReadiness(platform: Platform, senderSaved?: boolean) {
  const sender = await loadSenderSettings(platform)
  const [capabilities, provider, before_first_signup] = await Promise.all([
    platform.mailer.capabilities(), providerWait(platform), senderNameWait(platform, senderSaved),
  ])
  const missing: Missing[] = provider ? [provider] : []
  const complete = senderIdentitySchema.safeParse(sender).success
  if (!complete) missing.push({ needs: 'sender_identity', stops: ['signup_pages', 'signup_confirmations', 'newsletters'],
    ask_owner: senderProfileSchema.safeParse(sender).success ? postalAddressWait
      : 'Ask the owner to save the business name, From address, reply-to and postal address in Settings → Sender identity.' })
  else if (landingBlocker(platform, true)) missing.push({ needs: 'signup_verification', stops: ['signup_pages'],
    ask_owner: 'Ask the owner to deploy both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY for this hostname.' })
  let unknown = false, inspected: { inspection?: SenderInspection } | undefined
  if (complete && capabilities.configured && capabilities.canSendMarketing) {
    const inspection = await platform.mailer.inspectSender?.(configuredFrom(platform.config))
    inspected = { inspection }
    if (!inspection?.ready || !inspection.lease) {
      // A provider or DNS read that failed is not evidence that anything is missing. A refused key is an answer.
      const refused = inspection?.reason === 'provider-access-denied'
      unknown = !refused && inspectionUnread(inspection)
      missing.push({ needs: refused ? 'provider_key' : unknown ? 'sender_check_unknown' : 'sender_check', stops: ['newsletters'],
        ask_owner: senderReasonText(inspection?.reason ?? 'verification-unavailable')
          + (unknown || refused ? '' : ' The owner clears this in Settings → Sender identity.') })
    }
  }
  if (capabilities.configured && (await activeProviderHolds(platform.database, capabilities.provider ?? platform.config.mailProvider ?? 'resend', 'email', sender.fromEmail)).length) {
    missing.push({ needs: 'provider_restriction', stops: ['newsletters'],
      ask_owner: 'The mail provider reports a restriction on this account or From domain. Ask the owner to resolve it with the provider.' })
  }
  // Off until the owner turns it on. Read here without using up the one request that a draft hands out.
  const outside = !companyMailRelay(platform.config) ? undefined : (await createCompanyMailStore(platform.database).switchState())?.outside ?? 'unknown'
  if (outside === 'unknown') missing.push({ needs: 'mail_to_customers_unknown', stops: ['newsletters'],
    ask_owner: 'Nothing yet. Mango has not heard from Run Edit Run whether mail to customers is on. It asks every minute, so read this again in a few minutes.' })
  if (outside === 'off') missing.push({ needs: 'mail_to_customers', stops: ['newsletters'],
    ask_owner: `${outsideOffWords} Until then a newsletter reaches only readers who confirmed a subscription through Run Edit Run. An import alone confirms nobody there.` })
  const partly = ['sender_check_unknown', 'mail_to_customers', 'mail_to_customers_unknown']
  const stopped = (work: Stops) => missing.some(item => item.stops.includes(work) && !partly.includes(item.needs))
  const signup_confirmations = stopped('signup_confirmations') ? 'blocked' : 'configured'
  return {
    provider: capabilities.provider ?? null,
    sender_name: sender.displayName,
    signup_pages: stopped('signup_pages') ? 'blocked' : 'ready',
    signup_form: publicFormState(complete, signup_confirmations),
    signup_confirmations,
    newsletters: stopped('newsletters') ? 'blocked' : unknown || outside === 'unknown' ? 'unknown' : outside === 'off' ? 'confirmed_readers_only' : 'ready',
    missing, before_first_signup,
    // Read after the inspection, which withdraws a check the provider or DNS no longer supports.
    sender_check: await senderCheckEnd(platform, Date.now(), inspected),
    note: 'Configured and ready describe settings and sender checks, never delivery. Drafts, audiences and private signup pages work while mail is blocked. mango.issues.review still decides each issue.',
  }
}
export type MailReadiness = Awaited<ReturnType<typeof mailReadiness>>
