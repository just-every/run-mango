import { withFirstRun, type FirstRunContent } from '@runeditrun/rer/modules/first-run';
import { firstRunContent } from './content';
import { productConfig } from '@/ext/config';
import { ulid } from '@/core/shared/ids';
import type { AppBindings, Platform } from '@/core/shared/platform';
import { createDraft } from '@/core/features/campaigns/create-draft';
import { escapeHtml } from '@/core/features/campaigns/email-html-policy';
import { defaultSignupFrequency, newsletterIntroSchema } from '@/core/features/audience/signup-settings';
import { loadSenderSettings } from '@/core/features/settings/sender-persistence';

const installer = 'mango-first-run';
const introOperation = 'installer.first-run.newsletter-intro';

async function seedNewsletter(platform: Platform, content: FirstRunContent) {
  const name = productConfig.productName;
  const intro = content.about === undefined ? '' : newsletterIntroSchema.parse(content.about);
  const offers = Array.isArray(content.offers)
    ? content.offers.slice(0, 5).flatMap(offer => typeof offer?.name === 'string' ? [offer.name] : [])
    : [];
  const db = platform.database.$client;
  if (intro) {
    const id = ulid(), now = Date.now();
    await db.batch([
      db.prepare(`INSERT INTO signup_settings (id,frequency_disclosure,newsletter_intro,updated_by,updated_at)
        SELECT 'newsletter',?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM lifecycle_audit_entries WHERE operation_key=?)
        ON CONFLICT(id) DO NOTHING`)
        .bind(defaultSignupFrequency, intro, installer, now, introOperation),
      db.prepare(`INSERT INTO lifecycle_audit_entries
        (id,operation_key,entity_type,entity_id,action,actor_type,actor_id,detail_json,occurred_at,created_at)
        SELECT ?,?,'signup-form','newsletter','signup.introduction.initialized','system',?,'{}',?,? WHERE changes()=1`)
        .bind(id, introOperation, installer, now, now),
    ]);
  }
  const sender = await loadSenderSettings(platform);
  const nameForEmail = escapeHtml(name);
  const topics = offers.length
    ? `<p>Here are a few things you can find at ${nameForEmail}:</p><ul>${offers.map(offer => `<li>${escapeHtml(offer)}</li>`).join('')}</ul>`
    : '';
  await createDraft(platform.database, {
    name: `Welcome to ${name}`,
    emailSubject: `Welcome to ${name}`,
    emailBody: `<p>Thanks for subscribing to the ${nameForEmail} newsletter.</p>`
      + (intro ? `<p>${escapeHtml(intro)}</p>` : '') + topics + `<p>Thanks for reading,<br>${nameForEmail}</p>`,
    senderName: sender.displayName.slice(0, 160),
    fromEmail: sender.fromEmail,
    replyToEmail: sender.replyToEmail,
    physicalAddress: sender.physicalAddress,
  }, { installer });
}

export function withNewsletterFirstRun<Handler extends { fetch?: (request: never, env: AppBindings, execution: never) => unknown }>(
  worker: Handler, platformFor: (env: AppBindings) => Platform,
) {
  return withFirstRun<AppBindings, Handler>(worker, {
    content: firstRunContent,
    apply: (env, content) => seedNewsletter(platformFor(env), content),
  });
}
