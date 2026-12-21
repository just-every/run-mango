import { defineTool, type ToolContext } from '../../../vendor/base/agent-door/index.ts'
import { sha256, stableJson } from '@/core/shared/ids'
import type { Platform } from '@/core/shared/platform'
import { findPublishedLandingPage } from '../audience/landing-pages/repository'
import { landingBlocker, landingImageExists } from '../audience/landing-pages/publication'
import { landingPath, landingTemplates } from '../audience/landing-pages/model'
import { signupDescription } from '../audience/signup-routes'
import { relaySubscribeSiteKey } from '../audience/signup-security'
import { loadSignupSettings } from '../audience/signup-settings'
import { loadSenderSettings } from '../settings/sender-persistence'
import { formId, formPage, invalid, list, ownedForm, slug, standard, type FormRecord } from './form-record'

export async function reviewForm(platform: Platform, ctx: ToolContext, form: FormRecord) {
  const page = formPage(form)
  const [sender, settings, publicPage] = await Promise.all([
    loadSenderSettings(platform), loadSignupSettings(platform),
    findPublishedLandingPage(ctx.db,form.slug,platform.agentInstallation),
  ])
  const { consentText, frequencyDisclosure } = signupDescription(platform,settings.frequencyDisclosure)
  const url = new URL(landingPath(form.slug),ctx.origin).href
  const active = publicPage?.id === form.form_id && publicPage.publishedAt === form.published_at
  const blockers = []
  const blocker = landingBlocker(platform,true)
  if (blocker) blockers.push(blocker.error)
  if (platform.config.mailOff) blockers.push('mail_unavailable')
  if (!form.image_base64 && !await landingImageExists(platform,page.imageSha256)) blockers.push('image_unavailable')
  if (form.unpublished_at !== null) blockers.push('retired')
  if (form.id === form.published_revision) blockers.push('already_published')
  if (publicPage && publicPage.id !== form.form_id) blockers.push('slug_unavailable')
  const content = {
    list: 'newsletter', slug: page.slug, title: page.title, description: page.description, template: page.template,
    action: landingTemplates[page.template].action, privacy_url: page.privacyUrl, image_sha256: page.imageSha256,
    consent_text: consentText, frequency: frequencyDisclosure, opt_in: 'double',
    verification: relaySubscribeSiteKey(platform) ? 'relay' : 'turnstile',
  }
  const review_digest = await sha256(stableJson({ content, sender, url, revision:form.id, previous:form.published_revision }))
  return {
    form_id: form.form_id, revision_id: form.id, version: form.version, ...content, review_digest, blockers,
    state: form.unpublished_at !== null ? 'retired' : active ? 'published' : form.published_at ? 'held' : 'draft',
    public_url: active ? url : null, proposed_url: url, published_revision_id: form.published_revision,
    published_at: form.published_at, unpublished_at: form.unpublished_at,
    pending_changes: form.id !== form.published_revision,
    note: 'The copy above is the latest save. Check the current public URL separately. Publication never authorizes a newsletter send.',
  }
}

export const formReview = (platform: Platform) => defineTool({
  name: 'mango.forms.review', title: 'Check your newsletter page and publication',
  description: 'Pass list newsletter and your form_id or the original slug. Inspect the latest saved copy, consent, publication state and URL. '
    + 'For publication use revision_id and review_digest. To remove use published_revision_id as revision_id.',
  scope: 'forms:inspect', readOnly: true, classes: ['standard'], clauses: ['FORM-001','FORM-004','SURFACE-007'],
  inputSchema: { type: 'object', properties: {list, form_id: formId, slug}, required: ['list'], additionalProperties: false },
  outputSchema: {type:'object'}, classify: standard, untrusted: true,
  async run(args,ctx) {
    if (!args.form_id && !args.slug) throw invalid('Pass form_id or slug.')
    return { result: await reviewForm(platform,ctx,await ownedForm(ctx,args)) }
  },
})
