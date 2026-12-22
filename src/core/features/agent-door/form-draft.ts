import { defineTool } from '../../../vendor/base/agent-door/index.ts'
import { ulid } from '@/core/shared/ids'
import type { Platform } from '@/core/shared/platform'
import { landingInput } from '../audience/landing-pages/model'
import { changed, formExecution, formId, formPage, formTarget, invalid, list, ownedForm, revisionId, slug, standard } from './form-record'
import { draftImage } from './form-image'

export const formDraft = (platform: Platform) => defineTool({
  name: 'mango.forms.draft',
  title: 'Save a private newsletter signup page',
  description: 'Save a new native form or replace your own draft. Pass all fields, including list newsletter. '
    + 'For edits include form_id, latest revision_id and the same slug. A new form needs one image the owner approved: pass image_base64 or image_sha256. Omit both on edits to keep it. '
    + 'The template sets the action button. Verification and affirmative email confirmation are required. Review before separate publication.',
  scope: 'forms:write', readOnly: false, classes: ['standard'], clauses: ['FORM-001','FORM-004','SURFACE-002'],
  inputSchema: {
    type: 'object', properties: {
      list, slug, form_id: formId, revision_id: revisionId,
      title: { type: 'string', minLength: 1, maxLength: 120 },
      description: { type: 'string', minLength: 1, maxLength: 1200 },
      template: { type: 'string', enum: ['waitlist','giveaway','event','launch'] },
      privacy_url: { type: 'string', maxLength: 500, pattern: '^https://' },
      image_sha256: { type: 'string', pattern: '^[a-f0-9]{64}$', description: 'Existing public Mango image hash.' },
      image_base64: { type: 'string', minLength: 1, maxLength: 131072, description: 'Public-safe JPEG, PNG, GIF or WebP, up to 96 KiB.' },
    },
    required: ['slug','list','title','description','template','privacy_url'], additionalProperties: false,
  },
  outputSchema: { type: 'object' }, classify: standard, target: formTarget,
  summary: args => ({ items: [`Save newsletter signup draft /join/${args.slug}`,String(args.title),String(args.description),
    String(args.privacy_url),String(args.template),String(args.image_sha256 ?? (args.image_base64 ? 'Attached image' : 'Keep image'))] }),
  async run(args, ctx) {
    if (!!args.form_id !== !!args.revision_id) throw invalid('Pass both form_id and revision_id for edits.')
    const prior = args.form_id ? await ownedForm(ctx,args) : null
    if (prior && (prior.id !== args.revision_id || prior.unpublished_at !== null)) throw changed()
    const retain = prior && !args.image_sha256 && !args.image_base64
    const hash = retain ? formPage(prior).imageSha256 : await draftImage(platform,args)
    const parsed = landingInput.safeParse({ slug: args.slug, template: args.template, title: args.title, description: args.description,
      privacyUrl: args.privacy_url, imageSha256: hash })
    if (!parsed.success || [parsed.data.title,parsed.data.description,parsed.data.privacyUrl].some(text => /[\x00-\x1f<>@]/.test(text))) {
      throw invalid('Use plain public copy without addresses, markup or control characters and a valid HTTPS privacy link.')
    }
    const page = parsed.data
    const { db, agent, person } = ctx
    const { business, guard } = await formExecution(ctx,platform,'draft',prior?.id)
    const now = ctx.now(), id = ulid(now), form = prior?.form_id ?? 'form_' + ulid(now)
    const version = (prior?.version ?? 0) + 1
    const [saved] = await db.batch([
      db.prepare(`INSERT INTO signup_form_revisions
        (id,form_id,version,slug,page_json,image_base64,business,sponsor_id,agent_id,operation_id,saved_at)
        SELECT ?,?,?,?,?,?,?,?,?,?,? WHERE ${guard.sql}
          AND (SELECT id FROM signup_form_revisions WHERE form_id=? ORDER BY version DESC LIMIT 1) IS ?
          AND NOT EXISTS(SELECT 1 FROM signup_landing_pages WHERE slug=? AND (id<>? OR unpublished_at IS NOT NULL))
        ON CONFLICT DO NOTHING RETURNING id`).bind(id,form,version,page.slug,JSON.stringify(page),
          retain ? prior.image_base64 : args.image_base64 ?? null,business,person.id,agent.id,ctx.operationId,now,
          ...guard.values,form,prior?.id ?? null,page.slug,form),
      db.prepare(`INSERT INTO lifecycle_audit_entries(id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'signup-landing-page',?,'signup.landing.drafted','agent',?,?,?,? WHERE changes()=1`)
        .bind(ulid(),'signup-landing-drafted:' + id,form,agent.id,JSON.stringify({revision:id,version}),now,now),
    ])
    if (!saved.results.length) throw changed()
    return { result: { form_id: form, revision_id: id, version, list: 'newsletter', slug: page.slug, state: 'draft',
      next: 'Read mango.forms.review. Saving does not publish or change an existing page.' } }
  },
})
